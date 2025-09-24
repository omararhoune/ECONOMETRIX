from fastapi import FastAPI, HTTPException, UploadFile, File, Depends, status
from fastapi.responses import StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm

from pydantic import BaseModel, ConfigDict
import pandas as pd
from sqlalchemy import create_engine, text, Column, Integer, String, Boolean
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker

import secrets
import hashlib
import requests
import numpy as np
import io
import json
import sys
from contextlib import redirect_stdout, redirect_stderr
import traceback
from datetime import datetime, timedelta, timezone
from jose import JWTError, jwt

from typing import Optional, List, Dict, Any, Union, Tuple, Annotated # Consolidated typing imports

import statsmodels.api as sm
from statsmodels.tsa.arima.model import ARIMA
from pandas.api.types import is_numeric_dtype, is_string_dtype, is_object_dtype, is_datetime64_any_dtype


app = FastAPI()
@app.on_event("startup")
async def startup_event():
    create_db_tables()
    print("Database tables checked/created.")

# --- Database Setup ---
SQLALCHEMY_DATABASE_URL = "sqlite:///./econometrix.db"
# For PostgreSQL/MySQL, it would look like:
# SQLALCHEMY_DATABASE_URL = "postgresql://user:password@postgre_host/db"
# SQLALCHEMY_DATABASE_URL = "mysql://user:password@mysql_host/db"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL, connect_args={"check_same_thread": False} # Needed for SQLite
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

# --- Database Models ---
class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String, unique=True, index=True)
    hashed_password = Column(String) # Store hashed passwords
    is_active = Column(Boolean, default=True)

# --- Dependency to get DB session ---
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
        



# --- Security Constants ---
# To generate a new secret key:
# import secrets
# print(secrets.token_urlsafe(32))
SECRET_KEY = "your-secret-key-here" # <<< IMPORTANT: Change this to a strong, random key in production!
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 30

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="api/token")

# --- Password Hashing Utilities ---
def hash_password(password: str) -> str:
    # Using SHA256 for hashing, salts are handled automatically by hashlib.pbkdf2_hmac if iterations are high enough
    # For stronger production systems, consider libraries like 'passlib'
    salt = secrets.token_bytes(16)
    hashed_password = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 100000)
    return (salt + hashed_password).hex()

def verify_password(plain_password: str, hashed_password_hex: str) -> bool:
    stored_bytes = bytes.fromhex(hashed_password_hex)
    salt = stored_bytes[:16]
    stored_hashed_password = stored_bytes[16:]
    hashed_input_password = hashlib.pbkdf2_hmac('sha256', plain_password.encode('utf-8'), salt, 100000)
    return secrets.compare_digest(hashed_input_password, stored_hashed_password)

# --- JWT Token Utilities ---
def create_access_token(data: dict, expires_delta: Optional[timedelta] = None):
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(minutes=15)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

# --- User Management & Authentication ---
def get_user(db: SessionLocal, username: str):
    return db.query(User).filter(User.username == username).first()

def authenticate_user(db: SessionLocal, username: str, password: str):
    user = get_user(db, username)
    if not user:
        return False
    if not verify_password(password, user.hashed_password):
        return False
    return user

async def get_current_user(token: str = Depends(oauth2_scheme), db: SessionLocal = Depends(get_db)):   
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username: str = payload.get("sub")
        if username is None:
            raise credentials_exception
        token_data = TokenData(username=username)
    except JWTError:
        raise credentials_exception
    user = get_user(db, username=token_data.username)
    if user is None:
        raise credentials_exception
    return user

# --- Function to create tables ---
def create_db_tables():
    Base.metadata.create_all(bind=engine)

# --- Helpers for JSON conversion ---
def _single_numpy_to_native(obj: Any):
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, np.floating):
        if np.isnan(obj):
            return None
        if np.isposinf(obj):
            return "Infinity"
        if np.isneginf(obj):
            return "-Infinity"
        return float(obj)
    if isinstance(obj, np.bool_):
        return bool(obj)
    return obj

def _deep_clean_json_values(obj: Any):
    if isinstance(obj, dict):
        return {k: _deep_clean_json_values(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_deep_clean_json_values(e) for e in obj]
    if isinstance(obj, np.ndarray):
        return [_deep_clean_json_values(e) for e in obj.tolist()]
    if isinstance(obj, np.floating):
        if np.isnan(obj):
            return None
        if np.isposinf(obj):
            return "Infinity"
        if np.isneginf(obj):
            return "-Infinity"
        return float(obj)
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, np.bool_):
        return bool(obj)
    return obj

# --- CORS ---
origins = [
    "http://localhost",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://127.0.0.1:5500",
    "null"
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- In-memory data storage ---
dataframes_store: Dict[str, pd.DataFrame] = {}
next_data_id = 0

def generate_data_id() -> str:
    global next_data_id
    current_id = f"data_{next_data_id}"
    next_data_id += 1
    return current_id

def get_dataframe_by_id(data_id: str) -> pd.DataFrame:
    df = dataframes_store.get(data_id)
    if df is None:
        raise HTTPException(status_code=404, detail=f"DataFrame with ID {data_id} not found.")
    return df

def save_dataframe_by_id(data_id: str, df: pd.DataFrame):
    dataframes_store[data_id] = df

# --- Pydantic Models ---
class SQLImportRequest(BaseModel):
    connectionString: str
    query: Optional[str] = "SELECT * FROM my_table"

class APIImportRequest(BaseModel):
    url: str
    headers: Optional[Dict[str, str]] = {}
    params: Optional[Dict[str, Any]] = {}

class DataIdRequest(BaseModel):
    data_id: str

class CleaningOperation(BaseModel):
    type: str
    column: Optional[str] = None
    method: Optional[str] = None
    value: Optional[Union[str, int, float, bool, None]] = None
    lower_bound: Optional[float] = None
    upper_bound: Optional[float] = None
    target_value: Optional[str] = None

class ApplyCleaningRequest(BaseModel):
    data_id: str
    operations: List[CleaningOperation]

class ExecuteCodeRequest(BaseModel):
    data_id: str
    code: str
    language: str

class FilterCondition(BaseModel):
    column: str
    operator: str
    value: Union[str, int, float, bool, None]

class DataFilterRequest(BaseModel):
    data_id: str
    filters: Optional[List[FilterCondition]] = []
    selected_columns: Optional[List[str]] = None

class OLSRequest(BaseModel):
    data_id: str
    dependent_var: str
    independent_vars: List[str]
    
class ARIMARequest(BaseModel):
    data_id: str
    series_name: str
    p: int
    d: int
    q: int    
class UnitRootTestRequest(BaseModel):
    data_id: str
    series_name: str
    
class ExportRequest(BaseModel):
    data_id: str
    format: str # e.g., 'csv', 'excel', 'json'
    file_name: Optional[str] = None
    
 
 
class UserBase(BaseModel):
    username: str

class UserCreate(UserBase):
    password: str

class UserLogin(UserBase):
    password: str


class UserResponse(UserBase):
    id: int
    is_active: bool

    model_config = ConfigDict(from_attributes=True) # <-- Changed to Pydantic v2 syntax

class Token(BaseModel):
    access_token: str
    token_type: str

class TokenData(BaseModel):
    username: Optional[str] = None
    
# --- Endpoints ---
@app.post("/api/data/preview")
async def get_data_preview(request: DataIdRequest):
    df = get_dataframe_by_id(request.data_id)
    column_info = [{"name": col, "dtype": str(df[col].dtype)} for col in df.columns]
    return {
        "data_preview": df.head().to_dict(orient="records"),
        "column_info": column_info
    }

# SQL Import Endpoint
@app.post("/api/import/sql")
async def import_from_sql(request: SQLImportRequest):
    try:
        engine = create_engine(request.connectionString)
        with engine.connect() as connection:
            df = pd.read_sql(text(request.query), con=connection)

        data_id = generate_data_id()
        save_dataframe_by_id(data_id, df)

        detection_results, suggested_actions, column_info = detect_and_suggest_cleaning(df)

        return {
            "message": f"Successfully imported {len(df)} rows from SQL.",
            "data_id": data_id,
            "detection_results": _deep_clean_json_values(detection_results),
            "suggested_actions": suggested_actions,
            "data_preview": df.head().to_dict(orient="records"),
            "column_info": column_info
        }
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"SQL import failed: {str(e)}")

# API Import Endpoint
@app.post("/api/import/api")
async def import_from_api(request: APIImportRequest):
    try:
        response = requests.get(request.url, headers=request.headers, params=request.params)
        response.raise_for_status() # Raise HTTPError for bad responses (4xx or 5xx)
        raw_data = response.json()

        df = None
        if isinstance(raw_data, list):
            # If it's a list, assume it's a list of records
            df = pd.DataFrame(raw_data)
        elif isinstance(raw_data, dict):
            # If it's a single dictionary, normalize it to handle nested structures
            df = pd.json_normalize([raw_data])
        else:
            raise ValueError("API response is neither a list nor a dictionary.")

        if df.empty:
            raise ValueError("API response resulted in an empty DataFrame.")

        data_id = generate_data_id()
        save_dataframe_by_id(data_id, df)

        detection_results, suggested_actions, column_info = detect_and_suggest_cleaning(df)

        return {
            "message": f"Successfully imported {len(df)} records from API.",
            "data_id": data_id,
            "detection_results": _deep_clean_json_values(detection_results), # MODIFIED
            "suggested_actions": suggested_actions,
            "data_preview": df.head().to_dict(orient="records"),
            "column_info": column_info
        }
    except requests.exceptions.RequestException as e:
        print("---------- START OF SERVER-SIDE ERROR TRACEBACK (API Request) ----------")
        traceback.print_exc()
        print("---------- END OF SERVER-SIDE ERROR TRACEBACK (API Request) ----------")
        raise HTTPException(status_code=500, detail=f"API request failed: {str(e)}")
    except ValueError as e:
        print("---------- START OF SERVER-SIDE ERROR TRACEBACK (API Value Error) ----------")
        traceback.print_exc()
        print("---------- END OF SERVER-SIDE ERROR TRACEBACK (API Value Error) ----------")
        raise HTTPException(status_code=500, detail=f"Failed to parse API response: {str(e)}")
    except Exception as e:
        print("---------- START OF SERVER-SIDE ERROR TRACEBACK (API Import) ----------")
        traceback.print_exc()
        print("---------- END OF SERVER-SIDE ERROR TRACEBACK (API Import) ----------")
        raise HTTPException(status_code=500, detail=f"API import failed: {str(e)}")

@app.post("/api/import/file")
async def import_from_file(file: UploadFile = File(...)):
    try:
        file_extension = file.filename.split(".")[-1].lower()
        contents = await file.read()

        df = None
        if file_extension == "csv":
            errors = []
            # Attempt 1: Try with common European/local settings (semicolon, comma decimal)
            try:
                df = pd.read_csv(io.StringIO(contents.decode('utf-8')), sep=';', decimal=',')
                # Basic sanity check: if only one column and delimiter is present in first row, likely a parsing issue
                if len(df.columns) <= 1 and (';' in contents.decode('utf-8').split('\n')[0]):
                    raise ValueError("Initial parse yielded a single column, likely incorrect semicolon/decimal handling.")
                # Auto-coerce types after successful parse
                for col in df.columns:
                   if pd.api.types.is_object_dtype(df[col]):
                       df[col] = pd.to_numeric(df[col], errors='coerce')
            except Exception as e:
                errors.append(f"Attempt 1 (sep=;, dec=,) failed: {e}")

            # Attempt 2: If the first attempt failed or looked suspicious, try standard US/default settings (comma, period decimal)
            if df is None or df.empty or len(df.columns) <= 1: # Only retry if first attempt genuinely failed or gave single col
                try:
                    contents_str_io = io.StringIO(contents.decode('utf-8')) # Reset stream
                    df = pd.read_csv(contents_str_io, sep=',', decimal='.')
                    for col in df.columns:
                       if pd.api.types.is_object_dtype(df[col]):
                           df[col] = pd.to_numeric(df[col], errors='coerce')
                except Exception as e:
                    errors.append(f"Attempt 2 (sep=,, dec=.) failed: {e}")

            if df is None or df.empty or len(df.columns) <= 1: # Final check after both attempts
                if errors:
                    detailed_error = "\n".join(errors)
                    raise HTTPException(status_code=400, detail=f"Failed to parse CSV after multiple attempts. Please check delimiter and decimal settings. Debug Info: {detailed_error}")
                else:
                    raise HTTPException(status_code=400, detail="Failed to parse CSV: Could not determine data structure or file is empty.")

        elif file_extension in ["xls", "xlsx"]:
            df = pd.read_excel(io.BytesIO(contents))
            if df.empty:
                 raise ValueError("Excel file resulted in an empty DataFrame.")
        elif file_extension == "json":
            raw_data_file = json.loads(contents.decode('utf-8'))
            if isinstance(raw_data_file, list):
                df = pd.DataFrame(raw_data_file)
            elif isinstance(raw_data_file, dict):
                df = pd.json_normalize([raw_data_file])
            else:
                raise ValueError("JSON file content is neither a list nor a dictionary.")
            if df.empty:
                raise ValueError("JSON file resulted in an empty DataFrame.")
        else:
            raise HTTPException(status_code=400, detail="Unsupported file type. Please upload CSV, Excel, or JSON.")

        # --- BEGIN FIX: More robust type inference and debugging prints ---
        print(f"\n--- DEBUG: DataFrame dtypes immediately after initial read (data_id will be assigned next) ---")
        print(df.dtypes)
        print(f"--- DEBUG: DataFrame head immediately after initial read ---")
        print(df.head())

        for col in df.columns:
            # Attempt numeric conversion
            # Replace common non-standard decimal separators (like comma) with period
            if df[col].dtype == 'object':
                cleaned_series = df[col].astype(str).str.replace(',', '.', regex=False) # Replace comma decimal
                attempt_numeric = pd.to_numeric(cleaned_series, errors='coerce')
            else:
                attempt_numeric = pd.to_numeric(df[col], errors='coerce')

            # If conversion to numeric is successful and has fewer NaNs (or same non-null count)
            # or it's currently non-numeric and becomes numeric, apply the conversion
            if is_numeric_dtype(attempt_numeric) and (
                (attempt_numeric.count() > df[col].count()) or
                (attempt_numeric.count() == df[col].count() and not is_numeric_dtype(df[col]))
            ):
                df[col] = attempt_numeric
                print(f"DEBUG: Converted column '{col}' to numeric. New dtype: {df[col].dtype}")
                continue # Move to next column if numeric conversion successful

            # If still not numeric, attempt datetime conversion
            if not is_numeric_dtype(df[col]) and not is_datetime64_any_dtype(df[col]):
                attempt_datetime = pd.to_datetime(df[col], errors='coerce')
                if is_datetime64_any_dtype(attempt_datetime) and (
                    (attempt_datetime.count() > df[col].count()) or
                    (attempt_datetime.count() == df[col].count() and not is_datetime64_any_dtype(df[col]))
                ):
                    df[col] = attempt_datetime
                    print(f"DEBUG: Converted column '{col}' to datetime. New dtype: {df[col].dtype}")
                    continue

        # Add debugging prints after type inference
        print(f"\n--- DEBUG: DataFrame dtypes after type inference ---")
        print(df.dtypes)
        print(f"--- DEBUG: Numeric columns detected after inference ---")
        print(df.select_dtypes(include=np.number).columns.tolist())
        # --- END FIX ---


        data_id = generate_data_id()
        save_dataframe_by_id(data_id, df) # Save the successfully imported df

        detection_results, suggested_actions, column_info = detect_and_suggest_cleaning(df)

        return {
            "message": f"Successfully imported {len(df)} rows from '{file.filename}'.",
            "data_id": data_id,
            "detection_results": _deep_clean_json_values(detection_results), # MODIFIED
            "suggested_actions": suggested_actions,
            "data_preview": df.head().to_dict(orient="records"),
            "column_info": column_info
        }
    except Exception as e:
        print("---------- START OF SERVER-SIDE ERROR TRACEBACK (File Import) ----------")
        traceback.print_exc() # This will print the full traceback to your uvicorn console
        print("---------- END OF SERVER-SIDE ERROR TRACEBACK (File Import) ----------")
        raise HTTPException(status_code=500, detail=f"File import failed: An error occurred while parsing the '{file_extension}' file. Please check its format. Error: {str(e)}")


@app.post("/api/data/detect-issues")
async def detect_issues_endpoint(request: DataIdRequest):
    df = get_dataframe_by_id(request.data_id)
    detection_results, suggested_actions, column_info = detect_and_suggest_cleaning(df)
    return {
        "message": "Data detection complete.",
        "detection_results": _deep_clean_json_values(detection_results), # MODIFIED
        "suggested_actions": suggested_actions,
        "column_info": column_info
    }

@app.post("/api/data/clean")
async def apply_cleaning_endpoint(request: ApplyCleaningRequest):
    df = get_dataframe_by_id(request.data_id).copy()
    cleaning_report_messages = []

    for op in request.operations:
        try:
            if op.column and op.column not in df.columns and op.type not in ["drop_duplicates", "dropna"]:
                cleaning_report_messages.append(f"Error: Column '{op.column}' not found for operation '{op.type}'. Skipping.")
                continue

            df, message = apply_single_cleaning_operation(df, op)
            cleaning_report_messages.append(message)
        except ValueError as e:
            cleaning_report_messages.append(f"Error applying {op.type} on {op.column}: {str(e)}")
        except Exception as e:
            cleaning_report_messages.append(f"An unexpected error occurred applying {op.type} on {op.column}: {str(e)}")

    save_dataframe_by_id(request.data_id, df)

    updated_detection_results, updated_suggested_actions, updated_column_info = detect_and_suggest_cleaning(df)

    return {
        "message": "Cleaning operations applied.",
        "report_messages": cleaning_report_messages,
        "data_id": request.data_id,
        "data_preview": df.head().to_dict(orient="records"),
        "updated_detection_results": _deep_clean_json_values(updated_detection_results), # MODIFIED
        "updated_suggested_actions": updated_suggested_actions,
        "column_info": updated_column_info
    }

# --- New Data Filtering Endpoint ---
@app.post("/api/data/filter")
async def filter_dataframe(request: DataFilterRequest):
    df_original = get_dataframe_by_id(request.data_id)
    df_filtered = df_original.copy()
    filter_messages = []

    try:
        # Apply row filters
        for condition in request.filters:
            col_name = condition.column
            operator = condition.operator
            value = condition.value

            if col_name not in df_filtered.columns:
                filter_messages.append(f"Warning: Column '{col_name}' not found for filtering. Skipping this filter condition.")
                continue

            series = df_filtered[col_name]
            # Ensure the series does not contain non-comparable types for numeric/datetime ops
            # Convert series if needed before comparison. This also handles NaNs
            if is_numeric_dtype(series) or is_datetime64_any_dtype(series):
                series = pd.to_numeric(series, errors='coerce') if is_numeric_dtype(series) else pd.to_datetime(series, errors='coerce')


            # Type conversion for the value for consistent comparison
            compare_value = None
            if value is not None:
                try:
                    if is_numeric_dtype(series):
                        compare_value = float(value)
                    elif is_datetime64_any_dtype(series):
                        compare_value = pd.to_datetime(value)
                    else: # Default to string for non-numeric/datetime or object type series
                        compare_value = str(value)
                except (ValueError, TypeError):
                    filter_messages.append(f"Warning: Could not convert filter value '{value}' for column '{col_name}' (series dtype: {series.dtype}). Skipping filter condition.")
                    continue


            initial_rows = len(df_filtered)
            if operator == "=":
                df_filtered = df_filtered[series == compare_value]
            elif operator == "!=":
                df_filtered = df_filtered[series != compare_value]
            elif operator == ">":
                # Ensure values are comparable (numeric or datetime)
                if not is_numeric_dtype(series) and not is_datetime64_any_dtype(series):
                    filter_messages.append(f"Warning: Operator '>' requires numeric or datetime column for '{col_name}'. Skipping.")
                    continue
                df_filtered = df_filtered[series > compare_value]
            elif operator == "<":
                if not is_numeric_dtype(series) and not is_datetime64_any_dtype(series):
                    filter_messages.append(f"Warning: Operator '<' requires numeric or datetime column for '{col_name}'. Skipping.")
                    continue
                df_filtered = df_filtered[series < compare_value]
            elif operator == ">=":
                if not is_numeric_dtype(series) and not is_datetime64_any_dtype(series):
                    filter_messages.append(f"Warning: Operator '>=' requires numeric or datetime column for '{col_name}'. Skipping.")
                    continue
                df_filtered = df_filtered[series >= compare_value]
            elif operator == "<=":
                if not is_numeric_dtype(series) and not is_datetime64_any_dtype(series):
                    filter_messages.append(f"Warning: Operator '<=' requires numeric or datetime column for '{col_name}'. Skipping.")
                    continue
                df_filtered = df_filtered[series <= compare_value]
            elif operator == "contains":
                if not (is_string_dtype(series) or is_object_dtype(series)):
                     filter_messages.append(f"Warning: Operator 'contains' requires string column for '{col_name}'. Skipping.")
                     continue
                df_filtered = df_filtered[series.astype(str).str.contains(str(compare_value), na=False, case=False)]
            elif operator == "starts_with":
                if not (is_string_dtype(series) or is_object_dtype(series)):
                     filter_messages.append(f"Warning: Operator 'starts_with' requires string column for '{col_name}'. Skipping.")
                     continue
                df_filtered = df_filtered[series.astype(str).str.startswith(str(compare_value), na=False)]
            elif operator == "ends_with":
                if not (is_string_dtype(series) or is_object_dtype(series)):
                     filter_messages.append(f"Warning: Operator 'ends_with' requires string column for '{col_name}'. Skipping.")
                     continue
                df_filtered = df_filtered[series.astype(str).str.endswith(str(compare_value), na=False)]
            elif operator == "is_null": # Custom operator for null check (value could be ignored or check if it's "True")
                df_filtered = df_filtered[series.isnull()]
                compare_value = "NULL" # For display purposes
            elif operator == "is_not_null":
                df_filtered = df_filtered[series.notnull()]
                compare_value = "NOT NULL" # For display purposes
            else:
                filter_messages.append(f"Warning: Unsupported operator '{operator}' for column '{col_name}' (type: {series.dtype}). Skipping filter.")
                continue

            if initial_rows != len(df_filtered):
                filter_messages.append(f"Applied filter '{col_name} {operator} {compare_value}'. Rows filtered: {int(initial_rows - len(df_filtered))}. Remaining rows: {int(len(df_filtered))}.")
            else:
                filter_messages.append(f"Applied filter '{col_name} {operator} {compare_value}'. No rows affected.")

        # Apply column selection AFTER row filtering
        if request.selected_columns is not None: # User explicitly provided column selection (even if empty)
            if not request.selected_columns: # Empty list means explicitly select no columns
                df_filtered = df_filtered.iloc[:,0:0] # Create an empty DataFrame with 0 columns
                filter_messages.append("No columns explicitly selected. Resulting in empty DataFrame with 0 columns.")
            else: # Select specific columns
                valid_columns = [col for col in request.selected_columns if col in df_filtered.columns]
                invalid_columns = [col for col in request.selected_columns if col not in df_filtered.columns]

                if invalid_columns:
                    filter_messages.append(f"Warning: Selected columns not found: {', '.join(invalid_columns)}. These were ignored.")

                if not valid_columns: # If all selected columns were invalid, or list of selections ended up empty
                    df_filtered = df_filtered.iloc[:,0:0]
                    filter_messages.append("No valid columns to select after filtering for existence. Resulting in empty DataFrame with 0 columns.")
                else:
                    df_filtered = df_filtered[valid_columns]
                    filter_messages.append(f"Selected columns: {', '.join(valid_columns)}. Columns remaining: {len(df_filtered.columns)}.")
        else: # request.selected_columns is None, meaning keep all columns implicitly
            filter_messages.append(f"All columns maintained (no explicit column selection). Columns remaining: {len(df_filtered.columns)}.")


        current_column_info = [{"name": col, "dtype": str(df_filtered[col].dtype)} for col in df_filtered.columns]
        current_detection_results, current_suggested_actions, _ = detect_and_suggest_cleaning(df_filtered)

        return {
            "message": f"Data filtering and selection applied successfully. Rows remaining: {len(df_filtered)}.",
            "report_messages": filter_messages,
            "data_id": request.data_id, # This endpoint acts as a view, not modifying the base data_id
            "data_preview": df_filtered.head().to_dict(orient="records"),
            "column_info": current_column_info,
            "updated_detection_results": _deep_clean_json_values(current_detection_results), # MODIFIED
            "updated_suggested_actions": current_suggested_actions,
        }

    except Exception as e:
        print("---------- START OF SERVER-SIDE ERROR TRACEBACK (Data Filter) ----------")
        traceback.print_exc()
        print("---------- END OF SERVER-SIDE ERROR TRACEBACK (Data Filter) ----------")
        raise HTTPException(status_code=500, detail=f"Error applying filters: {str(e)}")


@app.post("/api/model/ols")
async def run_ols_regression(request: OLSRequest):
    try:
        df = get_dataframe_by_id(request.data_id)

        # Drop rows with any NaN values in the selected columns to ensure valid regression
        # statsmodels OLS does not handle NaNs by default for estimation
        selected_cols = [request.dependent_var] + request.independent_vars
        df_model = df[selected_cols].dropna()

        if df_model.empty:
            raise HTTPException(status_code=400, detail="DataFrame is empty after dropping NaNs in selected variables. Cannot run OLS.")
        if len(df_model) < len(request.independent_vars) + 1:
            raise HTTPException(status_code=400, detail="Not enough observations after dropping NaNs to estimate all coefficients.")

        y = df_model[request.dependent_var]
        X = df_model[request.independent_vars]

        # Add a constant (intercept) to the independent variables
        X = sm.add_constant(X)

        # Perform OLS regression
        model = sm.OLS(y, X)
        results = model.fit()

        # Extract key statistics
        coefficients_data = {}
        for var_name, coeff in results.params.items():
            if var_name == 'const':
                display_name = 'Intercept'
            else:
                display_name = var_name

            coefficients_data[display_name] = {
                "coefficient": _single_numpy_to_native(coeff),
                "std_err": _single_numpy_to_native(results.bse[var_name]),
                "t_value": _single_numpy_to_native(results.tvalues[var_name]),
                "p_value": _single_numpy_to_native(results.pvalues[var_name])
            }

        response_data = {
            "message": "OLS Regression executed successfully.",
            "dependent_var": request.dependent_var,
            "n_observations": _single_numpy_to_native(int(results.nobs)), # Ensure int conversion
            "r_squared": _single_numpy_to_native(results.rsquared),
            "adj_r_squared": _single_numpy_to_native(results.rsquared_adj),
            "f_statistic": _single_numpy_to_native(results.fvalue),
            "f_pvalue": _single_numpy_to_native(results.f_pvalue),
            "coefficients": coefficients_data,
            # You can add more results here if needed, e.g., residuals, confidence intervals
        }
        return _deep_clean_json_values(response_data) # Clean the entire response object

    except HTTPException as e:
        raise e # Re-raise FastAPI HTTPExceptions
    except Exception as e:
        print("---------- START OF SERVER-SIDE ERROR TRACEBACK (OLS Regression) ----------")
        traceback.print_exc()
        print("---------- END OF SERVER-SIDE ERROR TRACEBACK (OLS Regression) ----------")
        # Return a 400 Bad Request for user-input related errors, or 500 for unexpected backend issues
        raise HTTPException(status_code=500, detail=f"OLS Regression failed: {str(e)}")
    
    
@app.post("/api/model/arima")
async def run_arima_model(request: ARIMARequest):
    try:
        df = get_dataframe_by_id(request.data_id)

        # Ensure the selected series is numeric and drop NaNs
        series = df[request.series_name].dropna()

        if series.empty:
            raise HTTPException(status_code=400, detail=f"Series '{request.series_name}' is empty after dropping NaNs. Cannot run ARIMA.")
        if not is_numeric_dtype(series):
            raise HTTPException(status_code=400, detail=f"Series '{request.series_name}' is not numeric. Please select a numeric column.")
        if len(series) < max(request.p, request.q) + request.d + 1: # Basic check for enough observations
            # <--- Make sure this line is indented 4 spaces relative to 'if'
            raise HTTPException(status_code=400, detail="Not enough observations to fit the ARIMA model with the specified orders.")

        # ARIMA model requires a Series with a datetime index for some functionalities
        # For simplicity, we'll proceed without strictly enforcing datetime index for now,
        # but it's a good practice for real time series.
        # If the index is not datetime, statsmodels might issue warnings or use integer index.

        # Fit ARIMA model
        # suppress_warnings=True is used to prevent statsmodels from printing warnings directly to stdout,
        # which might interfere with FastAPI's JSON response or console output.
        model = ARIMA(series, order=(request.p, request.d, request.q))        
        results = model.fit()

        # Extract key statistics
        coefficients_data = {}
        for var_name, coeff in results.params.items():
            coefficients_data[var_name] = {
                "coefficient": _single_numpy_to_native(coeff),
                "std_err": _single_numpy_to_native(results.bse.get(var_name)), # Use .get() for robustness
                "t_value": _single_numpy_to_native(results.tvalues.get(var_name)),
                "p_value": _single_numpy_to_native(results.pvalues.get(var_name))
            }
        
        # Remove redundant 'const' if it's the only one and not needed for ARIMA specific output
        if 'const' in coefficients_data and len(coefficients_data) > 1:
             coefficients_data['Intercept'] = coefficients_data.pop('const')


        response_data = {
            "message": f"ARIMA({request.p},{request.d},{request.q}) Model executed successfully.",
            "series_name": request.series_name,
            "p": request.p,
            "d": request.d,
            "q": request.q,
            "log_likelihood": _single_numpy_to_native(results.llf),
            "aic": _single_numpy_to_native(results.aic),
            "bic": _single_numpy_to_native(results.bic),
            "n_observations": _single_numpy_to_native(int(results.nobs)),
            "coefficients": coefficients_data,
            # You can add more ARIMA specific results here, e.g., summary.as_html() or forecast
        }
        return _deep_clean_json_values(response_data) # Clean the entire response object

    except HTTPException as e:
        raise e # Re-raise FastAPI HTTPExceptions
    except Exception as e:
        print("---------- START OF SERVER-SIDE ERROR TRACEBACK (ARIMA Model) ----------")
        traceback.print_exc()
        print("---------- END OF SERVER-SIDE ERROR TRACEBACK (ARIMA Model) ----------")
        # Return a 400 Bad Request for user-input related errors, or 500 for unexpected backend issues
        raise HTTPException(status_code=500, detail=f"ARIMA Model failed: {str(e)}")

# --- Custom Code Execution Endpoint ---
@app.post("/api/execute-code/python")
async def execute_python_code(request: ExecuteCodeRequest):
    """
    Executes Python code submitted by the user on the current DataFrame.

    WARNING: This implementation uses exec() which is inherently unsafe with untrusted user input.
    DO NOT USE IN A PRODUCTION ENVIRONMENT WITHOUT PROPER SANDBOXING.
    Malicious code can harm your system, steal data, or crash the application.
    For a production system, use an isolated environment (e.g., Docker container, microservice).
    """
    if request.language != "python":
        raise HTTPException(status_code=400, detail="Only 'python' language is supported currently.")

    df_original = get_dataframe_by_id(request.data_id)
    df_copy = df_original.copy() # Operate on a copy to allow user to re-run or inspect state before saving

    output_stream = io.StringIO()
    error_stream = io.StringIO()
    execution_result = {}
    new_data_id = request.data_id

    local_scope = {
        'df': df_copy,
        'pd': pd,
        'np': np,
        'sys': sys,
        'io': io,
        'requests': requests,
        'dataframes_store': dataframes_store,
        'generate_data_id': generate_data_id
    }
    global_scope = local_scope

    try:
        with redirect_stdout(output_stream), redirect_stderr(error_stream):
            exec(request.code, global_scope, local_scope)

        returned_df = local_scope.get('df', df_copy)

        if id(returned_df) != id(df_original):
            if not df_original.equals(returned_df):
                save_dataframe_by_id(request.data_id, returned_df)
                message = f"Python code executed successfully. DataFrame '{request.data_id}' updated."
                updated_df_head = returned_df.head().to_dict(orient="records")
            else:
                 message = "Python code executed successfully. No changes to DataFrame detected."
                 updated_df_head = df_original.head().to_dict(orient="records")
        else:
            message = "Python code executed successfully. No DataFrame update detected, check output."
            updated_df_head = df_original.head().to_dict(orient="records")

        updated_detection_results, updated_suggested_actions, updated_column_info = detect_and_suggest_cleaning(returned_df)

        execution_result = {
            "success": True,
            "message": message,
            "stdout": output_stream.getvalue(),
            "stderr": error_stream.getvalue(),
            "data_id": new_data_id,
            "data_preview": updated_df_head,
            "column_info": updated_column_info,
            "updated_detection_results": _deep_clean_json_values(updated_detection_results), # MODIFIED
            "updated_suggested_actions": updated_suggested_actions,
        }

    except Exception as e:
        print("---------- START OF SERVER-SIDE ERROR TRACEBACK (Code Execution) ----------")
        traceback.print_exc()
        print("---------- END OF SERVER-SIDE ERROR TRACEBACK (Code Execution) ----------")
        execution_result = {
            "success": False,
            "message": f"Error executing Python code: {str(e)}",
            "stdout": output_stream.getvalue(),
            "stderr": error_stream.getvalue() + f"\nTraceback: {str(e)}",
            "data_id": request.data_id,
            "data_preview": df_original.head().to_dict(orient="records"),
            "column_info": [{"name": col, "dtype": str(df_original[col].dtype)} for col in df_original.columns],
            "updated_detection_results": {},
            "updated_suggested_actions": [],
        }

    return execution_result

# --- Core Cleaning Functions ---
def detect_and_suggest_cleaning(df: pd.DataFrame):
    detection_results = {
        "missing_values": {},
        "duplicates": {"count": 0},
        "outliers": {},
        "inconsistent_formats": {},
        "wrong_data_types": {},
        "inconsistent_categories": {}
    }
    suggested_actions = []

    # If DataFrame is empty, just return empty results
    if df.empty:
        column_info = [] # No columns for empty df
        return detection_results, suggested_actions, column_info

    missing_counts = df.isnull().sum()
    for col, count in missing_counts.items():
        if count > 0:
            percent = round((count / len(df) * 100), 2) # FIXED: Used native Python round()
            detection_results["missing_values"][col] = f"{percent}% ({int(count)} values)"


            if is_numeric_dtype(df[col]):
                suggested_actions.append(f"Fill missing in '{col}' with mean/median/0 (Numeric).")
            elif is_string_dtype(df[col]) or is_datetime64_any_dtype(df[col]):
                suggested_actions.append(f"Fill missing in '{col}' with mode/previous/next value.")
            else:
                suggested_actions.append(f"Handle missing in '{col}'.")

    num_duplicates = df.duplicated().sum()
    if num_duplicates > 0:
        detection_results["duplicates"]["count"] = int(num_duplicates) # Cast to native Python int
        suggested_actions.append(f"Remove {int(num_duplicates)} duplicate rows (Global).") # Cast in f-string too

    for col in df.select_dtypes(include=np.number).columns:
        # Skip outlier detection if series is too small or has too many NaNs to get quantiles
        if df[col].count() < 4: # Need at least 4 non-NA points for meaningful quartiles typically
            continue
        Q1 = df[col].quantile(0.25)
        Q3 = df[col].quantile(0.75)
        IQR = Q3 - Q1
        lower_bound_outlier = Q1 - 1.5 * IQR
        upper_bound_outlier = Q3 + 1.5 * IQR
        outliers = df[(df[col] < lower_bound_outlier) | (df[col] > upper_bound_outlier)][col]
        if not outliers.empty and len(outliers) > 0:
            detection_results["outliers"][col] = f"{int(len(outliers))} outliers detected (IQR method)." # Cast to native Python int
            suggested_actions.append(f"Winsorize or remove outliers in '{col}'.")

    for col in df.select_dtypes(include=['object', 'string']).columns:
        if df[col].nunique() > 50 and len(df) > 100:
            detection_results["inconsistent_categories"][col] = "High cardinality or potential inconsistent text values."
            suggested_actions.append(f"Standardize text formats in '{col}'.")
        elif df[col].nunique() > 1 and df[col].dropna().astype(str).apply(lambda x: x.strip().lower()).nunique() < df[col].nunique(): # Added .astype(str) for robustness
            detection_results["inconsistent_categories"][col] = "Potential inconsistent casing/whitespace in categories."
            suggested_actions.append(f"Standardize text formats (e.g., trim, lowercase) in '{col}'.")

    for col in df.columns:
        if is_string_dtype(df[col]) or is_object_dtype(df[col]):
            temp_numeric = pd.to_numeric(df[col], errors='coerce')
            if df[col].count() > 0 and temp_numeric.notna().sum() / df[col].count() > 0.9: # Ensure there's data to compare
                detection_results["wrong_data_types"][col] = "Potential Numeric (currently text)"
                suggested_actions.append(f"Convert '{col}' to numeric type.")

            temp_datetime = pd.to_datetime(df[col], errors='coerce')
            if df[col].count() > 0 and temp_datetime.notna().sum() / df[col].count() > 0.9 and not is_datetime64_any_dtype(df[col]): # Ensure data exists
                detection_results["wrong_data_types"][col] = "Potential Datetime (currently text)"
                suggested_actions.append(f"Convert '{col}' to datetime type.")
        elif is_numeric_dtype(df[col]) and df[col].nunique() < (len(df) * 0.1) and df[col].nunique() < 20:
             if df[col].nunique() > 1:
                detection_results["wrong_data_types"][col] = "Potential Categorical (currently numeric)"
                suggested_actions.append(f"Convert '{col}' to categorical type.")

    column_info = [{"name": col, "dtype": str(df[col].dtype)} for col in df.columns]

    return detection_results, suggested_actions, column_info

def apply_single_cleaning_operation(df: pd.DataFrame, operation: CleaningOperation) -> tuple[pd.DataFrame, str]:
    op_type = operation.type
    column = operation.column
    method = operation.method
    value = operation.value
    lower_bound_percentile = operation.lower_bound
    upper_bound_percentile = operation.upper_bound
    target_value = operation.target_value

    report_message = f"Applied '{op_type}'"
    if column:
        report_message += f" on column '{column}'"

    original_rows = len(df)

    if op_type == "dropna":
        if column:
            df.dropna(subset=[column], inplace=True)
            report_message += f": removed rows with missing values in '{column}'."
        else:
            df.dropna(inplace=True)
            report_message += f": removed rows with any missing values."
        removed_rows = original_rows - len(df)
        report_message += f" ({int(removed_rows)} rows removed)." # Cast here
    elif op_type == "drop_duplicates":
        if column:
            df.drop_duplicates(subset=[column], inplace=True)
            report_message += f": removed duplicate rows based on '{column}'."
        else:
            df.drop_duplicates(inplace=True)
            report_message += f": removed all duplicate rows."
        removed_rows = original_rows - len(df)
        report_message += f" ({int(removed_rows)} rows removed)." # Cast here

    elif op_type == "fillna" and column:
        if not df[column].isnull().any():
            report_message += f": no missing values in '{column}'. No action taken."
            return df, report_message

        if method == "mean":
            if is_numeric_dtype(df[column]):
                fill_val = df[column].mean()
                df[column].fillna(fill_val, inplace=True)
                report_message += f" using mean ({float(fill_val):.2f})." # Cast here
            else:
                raise ValueError(f"Cannot fill non-numeric column '{column}' with mean.")
        elif method == "median":
            if is_numeric_dtype(df[column]):
                fill_val = df[column].median()
                df[column].fillna(fill_val, inplace=True)
                report_message += f" using median ({float(fill_val):.2f})." # Cast here
            else:
                raise ValueError(f"Cannot fill non-numeric column '{column}' with median.")
        elif method == "mode":
            fill_val = df[column].mode()[0] if not df[column].mode().empty else None
            if fill_val is not None:
                df[column].fillna(fill_val, inplace=True)
                report_message += f" using mode ('{str(fill_val)}')." # Ensure string conversion
            else:
                report_message += f": no mode found to fill missing values."
        elif method == "ffill":
            df[column].fillna(method='ffill', inplace=True)
            report_message += f" using forward fill."
        elif method == "bfill":
            df[column].fillna(method='bfill', inplace=True)
            report_message += f" using backward fill."
        elif value is not None:
            df[column].fillna(value, inplace=True)
            report_message += f" with custom value '{value}'."
        else:
            raise ValueError(f"Invalid fillna method or value for column '{column}'.")

    elif op_type == "set_dtype" and column and value:
        initial_dtype = str(df[column].dtype)
        try:
            if value == "numeric":
                df[column] = pd.to_numeric(df[column], errors='coerce')
                report_message += f": converted to numeric (errors coerced from {initial_dtype})."
            elif value == "datetime":
                df[column] = pd.to_datetime(df[column], errors='coerce')
                report_message += f": converted to datetime (errors coerced from {initial_dtype})."
            elif value == "boolean":
                df[column] = df[column].astype(bool)
                report_message += f": converted to boolean (from {initial_dtype})."
            elif value == "categorical":
                df[column] = df[column].astype('category')
                report_message += f": converted to categorical (from {initial_dtype})."
            else:
                raise ValueError(f"Unsupported target type '{value}' for column '{column}'.")
        except Exception as e:
            raise ValueError(f"Failed to convert column '{column}' to '{value}': {str(e)}")

    elif op_type == "winsorize" and column and lower_bound_percentile is not None and upper_bound_percentile is not None:
        if is_numeric_dtype(df[column]):
            # Skip winsorization if series has too many NaNs to get quantiles
            if df[column].count() < 2:
                report_message += f": not enough data for winsorization in '{column}'. No action taken."
                return df, report_message

            q_lower = df[column].quantile(lower_bound_percentile)
            q_upper = df[column].quantile(upper_bound_percentile)

            initial_count_lower = (df[column] < q_lower).sum()
            initial_count_upper = (df[column] > q_upper).sum()
            initial_count_total = initial_count_lower + initial_count_upper

            df[column] = df[column].clip(lower=q_lower, upper=q_upper)
            report_message += f": values winsorized at {float(lower_bound_percentile)*100:.0f}% ({float(q_lower):.2f}) and {float(upper_bound_percentile)*100:.0f}% ({float(q_upper):.2f}) ({int(initial_count_total)} values affected)." # Cast here
        else:
            raise ValueError(f"Cannot winsorize non-numeric column '{column}'.")

    elif op_type == "standardize_text" and column:
        if is_string_dtype(df[column]) or is_object_dtype(df[column]):
            initial_nunique = df[column].nunique()
            df[column] = df[column].astype(str).str.strip().str.lower()
            if target_value:
                df[column] = df[column].str.replace(target_value.lower(), target_value.lower(), regex=False)
                report_message += f": basic text standardization and replaced with '{target_value}' in '{column}'."
            else:
                report_message += f": basic text standardization (trim, lowercase) applied to '{column}'."
            final_nunique = df[column].nunique()
            if final_nunique < initial_nunique:
                report_message += f" ({int(initial_nunique - final_nunique)} unique values consolidated)." # Cast here
        else:
            raise ValueError(f"Cannot standardize text in non-text column '{column}'.")

    else:
        raise ValueError(f"Unrecognized or incomplete cleaning operation: {operation.dict()}")

    return df, report_message

@app.post("/api/data/summary-statistics")
async def get_summary_statistics(request: DataIdRequest):
    df = get_dataframe_by_id(request.data_id)

    # Add debugging prints for DataFrame dtypes before calculating summary stats
    print(f"\n--- DEBUG (Summary Statistics): DataFrame dtypes for data_id '{request.data_id}' ---")
    print(df.dtypes)
    print(f"--- DEBUG (Summary Statistics): Numeric/Boolean columns for data_id '{request.data_id}' ---")
    numeric_or_bool_cols = df.select_dtypes(include=['number', 'bool']).columns.tolist()
    print(numeric_or_bool_cols)

    summary_stats = []
    # Only calculate stats if DataFrame is not empty
    if df.empty:
        print(f"DEBUG (Summary Statistics): DataFrame is empty for data_id '{request.data_id}'. Returning empty stats.")
        return {"summary_statistics": summary_stats}

    for col in df.select_dtypes(include=['number', 'bool']).columns:
        series = df[col].astype(float) if df[col].dtype == 'bool' else df[col]

        if series.empty or series.count() == 0: # Ensure there's non-null data to calculate stats
            print(f"DEBUG (Summary Statistics): Column '{col}' is empty or all nulls. Skipping stats.")
            summary_stats.append({
                "column": col,
                "count": 0,
                "mean": None, "std": None, "min": None, "25%": None,
                "50%": None, "75%": None, "max": None, "variance": None,
                "skewness": None, "kurtosis": None,
            })
            continue

        desc = series.describe().to_dict()

        variance = series.var()
        std_dev = series.std()
        skewness = series.skew()
        kurtosis = series.kurt()

        # Use _single_numpy_to_native for individual conversions before adding to list
        summary_stats.append({
            "column": col,
            "count": _single_numpy_to_native(desc.get('count', 0)), # Use helper
            "mean": _single_numpy_to_native(round(desc.get('mean', np.nan), 2)) if pd.notna(desc.get('mean', np.nan)) else None,
            "std": _single_numpy_to_native(round(std_dev, 2)) if pd.notna(std_dev) else None,
            "min": _single_numpy_to_native(round(desc.get('min', np.nan), 2)) if pd.notna(desc.get('min', np.nan)) else None,
            "25%": _single_numpy_to_native(round(desc.get('25%', np.nan), 2)) if pd.notna(desc.get('25%', np.nan)) else None,
            "50%": _single_numpy_to_native(round(desc.get('50%', np.nan), 2)) if pd.notna(desc.get('50%', np.nan)) else None,
            "75%": _single_numpy_to_native(round(desc.get('75%', np.nan), 2)) if pd.notna(desc.get('75%', np.nan)) else None,
            "max": _single_numpy_to_native(round(desc.get('max', np.nan), 2)) if pd.notna(desc.get('max', np.nan)) else None,
            "variance": _single_numpy_to_native(round(variance, 2)) if pd.notna(variance) else None,
            "skewness": _single_numpy_to_native(round(skewness, 2)) if pd.notna(skewness) else None,
            "kurtosis": _single_numpy_to_native(round(kurtosis, 2)) if pd.notna(kurtosis) else None,
        })
    print(f"DEBUG (Summary Statistics): Successfully generated {len(summary_stats)} summary statistics entries.")
    return {"summary_statistics": summary_stats}

@app.post("/api/data/column-info")
async def get_column_info_endpoint(request: DataIdRequest):
    df = get_dataframe_by_id(request.data_id)
    column_info = [{"name": col, "dtype": str(df[col].dtype)} for col in df.columns]
    print(f"DEBUG (Column Info): Retrieved column info for data_id '{request.data_id}': {column_info}")
    return {"column_info": column_info}

@app.post("/api/statistics/correlation-matrix")
async def get_correlation_matrix(request: DataIdRequest):
    df = get_dataframe_by_id(request.data_id)

    # Add debugging prints for DataFrame dtypes before calculating correlation matrix
    print(f"\n--- DEBUG (Correlation Matrix): DataFrame dtypes for data_id '{request.data_id}' ---")
    print(df.dtypes)
    print(f"--- DEBUG (Correlation Matrix): Numeric columns for data_id '{request.data_id}' ---")
    numeric_cols_for_corr = df.select_dtypes(include=['number']).columns.tolist()
    print(numeric_cols_for_corr)


    numeric_df = df.select_dtypes(include=['number'])

    if numeric_df.empty:
        print(f"DEBUG (Correlation Matrix): No numeric columns found for correlation matrix for data_id '{request.data_id}'. Returning empty.")
        return {"correlation_matrix": {}, "message": "No numeric columns found for correlation matrix."}

    correlation_matrix = numeric_df.corr().round(2)
    print(f"DEBUG (Correlation Matrix): Successfully calculated correlation matrix.")
    return {"correlation_matrix": _deep_clean_json_values(correlation_matrix.to_dict(orient='index'))} 

@app.post("/api/statistics/unit-root-test")
async def run_unit_root_test(request: UnitRootTestRequest):
    try:
        df = get_dataframe_by_id(request.data_id)
        series = df[request.series_name].dropna()

        # Add debugging prints for the series used in Unit Root Test
        print(f"\n--- DEBUG (Unit Root Test): Series '{request.series_name}' for data_id '{request.data_id}' ---")
        print(f"Series head:\n{series.head()}")
        print(f"Series dtype: {series.dtype}")
        print(f"Series count: {series.count()}")


        if series.empty:
            print(f"DEBUG (Unit Root Test): Series '{request.series_name}' is empty after dropping NaNs. Raising HTTPException.")
            raise HTTPException(status_code=400, detail=f"Series '{request.series_name}' is empty after dropping NaNs. Cannot perform Unit Root Test.")
        if not is_numeric_dtype(series):
            print(f"DEBUG (Unit Root Test): Series '{request.series_name}' is not numeric ({series.dtype}). Raising HTTPException.")
            raise HTTPException(status_code=400, detail=f"Series '{request.series_name}' is not numeric. Please select a numeric column.")
        if len(series) < 5: # ADF test usually requires a minimum number of observations
            print(f"DEBUG (Unit Root Test): Series '{request.series_name}' has too few observations ({len(series)}) for ADF test. Raising HTTPException.")
            raise HTTPException(status_code=400, detail=f"Series '{request.series_name}' has too few observations ({len(series)}) for ADF test. At least 5 are recommended.")

        # Perform Augmented Dickey-Fuller test
        # default: regression='c' (constant), autolag='AIC'
        adf_result = sm.tsa.stattools.adfuller(series)
        print(f"DEBUG (Unit Root Test): ADF test successful for series '{request.series_name}'.")

        output = {
            "test_statistic": adf_result[0],
            "p_value": adf_result[1],
            "n_lags": adf_result[2],
            "n_observations": adf_result[3],
            "critical_values": adf_result[4],
            "used_regression_type": "Constant (c)", # default for adfuller
            "series_name": request.series_name, # Added series_name for display
            "message": f"Augmented Dickey-Fuller Test for series '{request.series_name}' completed."
        }

        # Add interpretation based on p-value and critical values
        if output["p_value"] < 0.05:
            output["interpretation"] = "The series appears to be stationary (reject null hypothesis of unit root) at the 5% significance level."
        elif output["test_statistic"] < output["critical_values"].get("5%", 0): # Compare test stat to 5% critical value
             output["interpretation"] = "The series appears to be stationary (reject null hypothesis of unit root) at the 5% significance level based on critical values."
        else:
            output["interpretation"] = "The series appears to be non-stationary (fail to reject null hypothesis of unit root) at the 5% significance level. Differencing may be required."


        return _deep_clean_json_values(output) # FIX: Apply deep_clean_json_values to the entire output

    except HTTPException as e:
        print(f"DEBUG (Unit Root Test): HTTPException caught: {e.detail}")
        raise e
    except Exception as e:
        print("---------- START OF SERVER-SIDE ERROR TRACEBACK (Unit Root Test) ----------")
        traceback.print_exc()
        print("---------- END OF SERVER-SIDE ERROR TRACEBACK (Unit Root Test) ----------")
        raise HTTPException(status_code=500, detail=f"Unit Root Test failed: {str(e)}")




@app.post("/api/data/export")
async def export_data(request: ExportRequest):
    df = get_dataframe_by_id(request.data_id)
    output = io.BytesIO()
    file_name = request.file_name if request.file_name else f"econometrix_export_{request.data_id}"

    if request.format == "csv":
        df.to_csv(output, index=False, encoding="utf-8")
        media_type = "text/csv"
        file_extension = "csv"
    elif request.format == "excel":
        df.to_excel(output, index=False, engine="xlsxwriter")
        media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        file_extension = "xlsx"
    elif request.format == "json":
        df.to_json(output, orient="records", indent=2)
        media_type = "application/json"
        file_extension = "json"
    else:
        raise HTTPException(status_code=400, detail="Unsupported export format. Choose 'csv', 'excel', or 'json'.")

    output.seek(0)
    return StreamingResponse(
        output,
        media_type=media_type,
        headers={"Content-Disposition": f"attachment; filename={file_name}.{file_extension}"}
    )
    
# --- User Registration Endpoint ---
@app.post("/api/users/register", response_model=UserResponse)
async def register_user(user: UserCreate, db: SessionLocal = Depends(get_db)):
    db_user = get_user(db, username=user.username)
    if db_user:
        raise HTTPException(status_code=400, detail="Username already registered")
    
    hashed_password = hash_password(user.password)
    new_user = User(username=user.username, hashed_password=hashed_password)
    db.add(new_user)
    db.commit()
    db.refresh(new_user)
    return new_user

# --- User Login / Token Endpoint ---
@app.post("/api/token", response_model=Token)
async def login_for_access_token(form_data: OAuth2PasswordRequestForm = Depends(), db: SessionLocal = Depends(get_db)):
    user = authenticate_user(db, form_data.username, form_data.password)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect username or password",
            headers={"WWW-Authenticate": "Bearer"},
        )
    access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = create_access_token(
        data={"sub": user.username}, expires_delta=access_token_expires
    )
    return {"access_token": access_token, "token_type": "bearer"}

# --- Protected Endpoint Example (for testing) ---
@app.get("/api/users/me", response_model=UserResponse)
async def read_users_me(current_user: User = Depends(get_current_user)):
    return current_user