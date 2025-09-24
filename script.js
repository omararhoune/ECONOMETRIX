// script.js

// === GLOBAL HELPER FUNCTIONS (Accessible everywhere) ===

/**
 * Toggles the visibility of commentary elements across the dashboard.
 * @param {boolean} hide - If true, comments will be hidden. If false, comments will be shown.
 */
function setCommentVisibility(hide) {
    if (hide) {
        document.body.classList.add('hide-comments');
        localStorage.setItem('hideComments', 'true');
    } else {
        document.body.classList.remove('hide-comments');
        localStorage.setItem('hideComments', 'false');
    }
}

// Apply saved preference immediately on script load, before DOMContentLoaded fires.
// This ensures comments are hidden/shown correctly even before specific page content loads.
const savedHidePreferenceOnLoad = localStorage.getItem('hideComments');
if (savedHidePreferenceOnLoad === 'true') {
    document.body.classList.add('hide-comments');
} else {
    document.body.classList.remove('hide-comments');
}


// === MAIN DOM CONTENT LOADED EVENT LISTENER ===
document.addEventListener('DOMContentLoaded', function() {
    // --- Authentication Management ---
    const PROTECTED_PAGES = [
        'statistics', 'modeling-forecasting', 'time-series',
        'forecast-visualization', 'financial', 'reports', 'settings'
    ];

    function isLoggedIn() {
        return localStorage.getItem('access_token') !== null;
    }

    function redirectToLogin() {
        if (window.location.pathname !== '/login.html') {
            window.location.href = 'login.html';
        }
    }

    function logout() {
        localStorage.removeItem('access_token');
        redirectToLogin();
    }

    // This block handles initial authentication and redirects if necessary.
    // It runs when the script loads, ensuring no direct access to protected pages without a token.
    const path = window.location.pathname;
    const isLoginPage = path === '/login.html';
    const isIndexPage = path === '/index.html';
    
    // Determine the page currently being loaded, or default to 'data-workbench' for index.html
    let currentPageName = 'data-workbench'; // Default
    if (isIndexPage) {
        const activePageElement = document.querySelector('.sidebar-nav li.active');
        if (activePageElement) {
            currentPageName = activePageElement.dataset.page;
        }
    } else if (path.startsWith('/pages/')) {
        currentPageName = path.replace('/pages/', '').replace('.html', '');
    }

    if (!isLoggedIn() && !isLoginPage) {
        // If on index.html and the determined current page is protected
        if (isIndexPage && PROTECTED_PAGES.includes(currentPageName)) {
            redirectToLogin();
            return;
        } 
        // If on any other HTML page (e.g., direct link to a /pages/ page) and not logged in
        else if (!isIndexPage) {
            redirectToLogin();
            return;
        }
    } else if (isLoggedIn() && isIndexPage) {
        // If logged in on index, ensure sidebar has an active page set
        const activePage = document.querySelector('.sidebar-nav li.active');
        if (!activePage) {
             const dataWorkbenchItem = document.querySelector('.sidebar-nav li[data-page="data-workbench"]');
             if (dataWorkbenchItem) {
                 dataWorkbenchItem.classList.add('active');
             }
        }
    }


    // --- Logout Button Listener ---
    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', function(e) {
            e.preventDefault();
            logout();
        });
    }

    const dynamicContentArea = document.getElementById('dynamicContentArea');
    const sidebarNavItems = document.querySelectorAll('.sidebar-nav li');

    // Centralized store for Chart.js instances to allow destruction when switching pages
    let chartInstances = {};
    // Stores the data_id of the currently loaded dataset
    let currentDataId = null;
    // Counter for unique IDs for filter rows
    let filterCounter = 0;


    // === CORE DASHBOARD UTILITY FUNCTIONS (Defined within DOMContentLoaded scope) ===
    // These functions are hoisted, meaning they are available throughout this DOMContentLoaded scope.

    /**
     * Helper function to destroy all active Chart.js instances.
     */
    function destroyAllCharts() {
        for (const chartId in chartInstances) {
            if (chartId && chartInstances[chartId]) {
                chartInstances[chartId].destroy();
                chartInstances[chartId] = null;
            }
        }
    }

    /**
    * Simulates a backend API call.
     * @param {string} endpoint - The API endpoint to call.
     * @param {object|FormData} payload - The data to send with the request.
     * @param {string} actionName - A descriptive name for the action being performed (for error messages).
     * @returns {Promise<object>} - A promise that resolves with the JSON response from the backend.
     * @throws {Error} - If the API call fails or returns an error status.
     */
    async function simulateBackendCall(endpoint, payload, actionName) {
        console.log(`Making call to ${endpoint} with payload:`, payload);
        let requestOptions;
        const token = localStorage.getItem('access_token');
        const headers = {};

        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }

        if (payload instanceof FormData) {
            // FormData automatically sets 'Content-Type': 'multipart/form-data'
            requestOptions = { method: 'POST', headers: headers, body: payload };
        } else {
            headers['Content-Type'] = 'application/json'; // Only add JSON type if not FormData
            requestOptions = {
                method: 'POST',
                headers: headers,
                body: JSON.stringify(payload)
            };
        }

        try {
            const response = await fetch(`http://127.0.0.1:8000${endpoint}`, requestOptions);

            if (!response.ok) {
                // If 401 Unauthorized, and not on login page, redirect to login
                if (response.status === 401 && window.location.pathname !== '/login.html') {
                    logout(); // Clear token and redirect
                    throw new Error("Authentication failed. Redirecting to login.");
                }

                const errorBody = await response.text();
                // Attempt to parse JSON error, fallback to text
                let errorDetails = errorBody;
                try {
                    const jsonError = JSON.parse(errorBody);
                    errorDetails = jsonError.detail || jsonError.message || errorBody;
                } catch (jsonParseError) {
                    // Not a JSON error, use plain text
                }

                throw new Error(`Failed to load data for '${actionName}'. Status: ${response.status} (${response.statusText}). Details: ${errorDetails.substring(0, 200)}...`);
            }
            const result = await response.json();

            // Update currentDataId and trigger relevant UI updates if applicable
            // This logic is somewhat coupled, but acceptable for a dashboard script.
            const dataUpdateEndpoints = [
                '/api/import/', '/api/data/clean', '/api/data/preview',
                '/api/data/detect-issues', '/api/data/filter', '/api/execute-code/python'
            ];
            const isDataUpdateEndpoint = dataUpdateEndpoints.some(ep => endpoint.startsWith(ep));

            if (isDataUpdateEndpoint) {
                // Ensure currentDataId is always updated if a new one is provided or retained.
                // This covers cases where `data_id` might change (e.g., after custom code).
                if (result.data_id) {
                    currentDataId = result.data_id;
                }

                // General updates for operations that modify or preview data
                if (result.data_preview && result.column_info) {
                    displayCleaningReport(result); // Display reports if available
                    updateDataPreview(result.data_preview, result.column_info, `Data updated after ${actionName}. Showing preview.`);
                    populateColumnSelect(result.column_info);
                    populateFilterDropdowns(result.column_info); // Also update filter dropdowns
                } else if (endpoint === '/api/data/detect-issues' && result.detection_results) {
                    displayCleaningReport(result); // Only display detection results if explicitly detected
                }

                // Specifically fetch summary statistics if data was imported, cleaned, or modified by custom code
                if (endpoint.startsWith('/api/import/') || endpoint === '/api/data/clean' || endpoint === '/api/execute-code/python') {
                   fetchSummaryStatistics(currentDataId);
                }
            }
            return result;
        } catch (error) {
            console.error('Error in simulateBackendCall:', error);
            throw error;
        }
    }
    /**
     * Loads HTML content into the dynamic content area and initializes its scripts.
     * @param {string} pageName - The name of the HTML file (e.g., 'data-workbench').
     */
    async function loadPage(pageName) {
        destroyAllCharts();
        dynamicContentArea.innerHTML = '<div class="widget"><p>Loading...</p></div>';

        try {
            const response = await fetch(`pages/${pageName}.html`);
            if (!response.ok) {
                const errorBody = await response.text();
                throw new Error(`Failed to load page content for '${pageName}.html'. Status: ${response.status} (${response.statusText}). Details: ${errorBody.substring(0, 200)}...`);
            }
            const htmlContent = await response.text();
            dynamicContentArea.innerHTML = htmlContent;

            if (pageInitFunctions[pageName]) {
                pageInitFunctions[pageName]();
            } else {
                console.warn(`No specific initialization function for page: ${pageName}`);
            }

        } catch (error) {
            console.error('Error loading page:', error);
            dynamicContentArea.innerHTML = `<div class="widget"><h2 style="color: #F44336;">Error</h2><p>${error.message}</p><p>Please ensure 'pages/${pageName}.html' exists and is accessible.</p></div>`;
        }
    }

    /**
     * Displays a report generated by cleaning or detection operations.
     * @param {object} report - The report object from the backend.
     */
    function displayCleaningReport(report) {
        const dataCleaningReportContent = document.getElementById('dataCleaningReportContent');
        if (!dataCleaningReportContent) return;

        let html = `<h3>Initial Data Scan Results:</h3>`;
        if (report.message) {
            html += `<p>${report.message}</p>`;
        }

        if (report.report_messages && report.report_messages.length > 0) {
            html += `<h4>Cleaning Log:</h4><ul>`;
            report.report_messages.forEach(msg => html += `<li>${msg}</li>`);
            html += `</ul>`;
        }

        const detectionResults = report.detection_results || report.updated_detection_results;
        if (detectionResults) {
            html += `<h4>Detected Issues:</h4>`;
            html += `<ul>`;
            for (const type in detectionResults) {
                if (Object.keys(detectionResults[type]).length > 0) {
                    html += `<li><strong>${type.replace(/_/g, ' ')}:</strong>`;
                    html += `<ul>`;
                    for (const key in detectionResults[type]) {
                        // Ensure values are stringified for display, especially if they are objects
                        html += `<li>${key}: ${JSON.stringify(detectionResults[type][key])}</li>`;
                    }
                    html += `</ul></li>`;
                }
            }
            html += `</ul>`;
        }

        const suggestedActions = report.suggested_actions || report.updated_suggested_actions;
        if (suggestedActions && suggestedActions.length > 0) {
            html += `<h4>Suggested Cleaning Actions:</h4>`;
            html += `<ul>`;
            suggestedActions.forEach(action => {
                html += `<li>${action}</li>`;
            });
            html += `</ul>`;
        } else {
            html += `<p>No immediate cleaning actions suggested or data is relatively clean.</p>`;
        }

        dataCleaningReportContent.innerHTML = html;
        showCleaningActions();
    }

    /**
     * Displays an error message in the cleaning report area.
     * @param {Error|string} error - The error object or message.
     * @param {string} actionName - The name of the action that failed.
     */
    function displayReportError(error, actionName) {
        const dataCleaningReportContent = document.getElementById('dataCleaningReportContent');
        if (!dataCleaningReportContent) return;
        const errorMessage = error instanceof Error ? error.message : String(error);
        dataCleaningReportContent.innerHTML = `<p style="color: #F44336;">Error during ${actionName}: ${errorMessage}</p>`;
        hideCleaningActions();
    }

    /**
     * Shows cleaning action buttons.
     */
    function showCleaningActions() {
        const acceptCleanBtn = document.getElementById('acceptCleanBtn');
        const reviewCleanBtn = document.getElementById('reviewCleanBtn');
        const skipCleanBtn = document.getElementById('skipCleanBtn');
        if (acceptCleanBtn) acceptCleanBtn.classList.remove('hidden');
        if (reviewCleanBtn) reviewCleanBtn.classList.remove('hidden');
        if (skipCleanBtn) skipCleanBtn.classList.remove('hidden');
    }

    /**
     * Hides cleaning action buttons and clears the report.
     */
    function hideCleaningActions() {
        const acceptCleanBtn = document.getElementById('acceptCleanBtn');
        const reviewCleanBtn = document.getElementById('reviewCleanBtn');
        const skipCleanBtn = document.getElementById('skipCleanBtn');
        const dataCleaningReportContent = document.getElementById('dataCleaningReportContent');

        if (acceptCleanBtn) acceptCleanBtn.classList.add('hidden');
        if (reviewCleanBtn) reviewCleanBtn.classList.add('hidden');
        if (skipCleanBtn) skipCleanBtn.classList.add('hidden');
        if (dataCleaningReportContent) dataCleaningReportContent.innerHTML = '<p class="no-report">No cleaning report available yet. Upload data to begin.</p>';
    }

    /**
     * Updates the data preview table.
     * @param {Array<object>} data - Array of data rows.
     * @param {Array<object>} columnInfo - Array of column objects (name, dtype).
     * @param {string} message - Message to display if data is empty.
     */
    function updateDataPreview(data, columnInfo, message) {
        const dataPreviewTable = document.getElementById('dataPreviewTable'); // Get the whole table wrapper
        const tableHeaders = document.getElementById('dataPreviewTableHeaders');
        const tableBody = document.getElementById('dataPreviewTableBody');
        const dataPreviewMessage = document.getElementById('dataPreviewMessage');
        if (!dataPreviewTable || !tableHeaders || !tableBody || !dataPreviewMessage) return;

        tableHeaders.innerHTML = '';
        tableBody.innerHTML = '';
        dataPreviewMessage.style.display = 'none';

        if (data && data.length > 0) {
            columnInfo.forEach(col => {
                const th = document.createElement('th');
                th.textContent = `${col.name} (${col.dtype})`;
                tableHeaders.appendChild(th);
            });

            // Fallback if columnInfo is empty but data exists (should ideally not happen if backend is consistent)
            if (columnInfo.length === 0 && data[0]) {
                Object.keys(data[0]).forEach(header => {
                    const th = document.createElement('th');
                    th.textContent = header;
                    tableHeaders.appendChild(th);
                });
            }

            data.forEach(row => {
                const tr = document.createElement('tr');
                // Use columnInfo names for consistent order, or fallback to row keys
                const headersToUse = columnInfo.length > 0 ? columnInfo.map(c => c.name) : Object.keys(row);
                headersToUse.forEach(header => {
                    const td = document.createElement('td');
                    td.textContent = row[header] !== null && row[header] !== undefined ? row[header] : 'N/A';
                    tr.appendChild(td);
                });
                tableBody.appendChild(tr);
            });
            dataPreviewTable.classList.remove('hidden'); // Show the table
            dataPreviewMessage.style.display = 'none';
        } else {
            dataPreviewTable.classList.add('hidden'); // Hide the table
            dataPreviewMessage.textContent = message;
            dataPreviewMessage.style.display = 'block';
        }

        populateFilterDropdowns(columnInfo); // Ensure filter dropdowns are updated
    }

    /**
     * Populates the cleaning action's column selection dropdown.
     * @param {Array<object>} columnInfo - Array of column objects (name, dtype).
     */
    function populateColumnSelect(columnInfo) {
        const cleaningColumnSelect = document.getElementById('cleaningColumnSelect');
        if (!cleaningColumnSelect) return;

        // Preserve selected value across refreshes
        const currentSelectedValue = cleaningColumnSelect.value;
        cleaningColumnSelect.innerHTML = '<option value="">-- Select a column --</option>';
        columnInfo.forEach(col => {
            const option = document.createElement('option');
            option.value = col.name;
            option.textContent = `${col.name} (${col.dtype})`;
            cleaningColumnSelect.appendChild(option);
        });
        if (currentSelectedValue && columnInfo.some(col => col.name === currentSelectedValue)) {
            cleaningColumnSelect.value = currentSelectedValue;
        }
    }

    /**
     * Attaches all dynamic event listeners for the Data Workbench page.
     * This is called on page load to ensure elements are interactive.
     */
    function attachDynamicEventListeners() {
        const sqlConnectionStrInput = document.getElementById('sqlConnectionStr');
        const importSqlBtn = document.getElementById('importSqlBtn');
        const apiUrlInput = document.getElementById('apiUrl');
        const importApiBtn = document.getElementById('importApiBtn');

        // Cleaning Action Elements
        const acceptCleanBtn = document.getElementById('acceptCleanBtn');
        const reviewCleanBtn = document.getElementById('reviewCleanBtn');
        const skipCleanBtn = document.getElementById('skipCleanBtn');
        const cleaningActionSelect = document.getElementById('cleaningActionSelect');
        const cleaningColumnSelect = document.getElementById('cleaningColumnSelect');
        const applyCleaningBtn = document.getElementById('applyCleaningBtn');
        const refreshDataBtn = document.getElementById('refreshDataBtn');
        const customFillValueGroup = document.getElementById('customFillValueGroup');
        const customFillValueInput = document.getElementById('customFillValueInput');
        const winsorizeBoundsGroup = document.getElementById('winsorizeBoundsGroup');
        const winsorizeLowerBound = document.getElementById('winsorizeLowerBound');
        const winsorizeUpperBound = document.getElementById('winsorizeUpperBound');

        // Custom Code Editor Elements
        const customCodeArea = document.getElementById('customCodeArea');
        const codeLanguageSelect = document.getElementById('codeLanguageSelect');
        const executeCustomCodeBtn = document.getElementById('executeCustomCodeBtn');
        const codeOutput = document.getElementById('codeOutput');


        if (importSqlBtn) {
            importSqlBtn.onclick = function() {
                const connectionString = sqlConnectionStrInput ? sqlConnectionStrInput.value : '';
                if (connectionString) {
                    console.log('Attempting to import from SQL:', connectionString);
                    simulateBackendCall('/api/import/sql', { connectionString: connectionString }, 'SQL Import')
                        .then(data => displayCleaningReport(data))
                        .catch(error => displayReportError(error, 'SQL Import'));
                } else {
                    alert('Please enter a SQL connection string.');
                }
            };
        }

        if (importApiBtn) {
            importApiBtn.onclick = function() {
                const apiUrl = apiUrlInput ? apiUrlInput.value : '';
                if (apiUrl) {
                    console.log('Attempting to import from API:', apiUrl);
                    simulateBackendCall('/api/import/api', { url: apiUrl }, 'API Import')
                        .then(data => displayCleaningReport(data))
                        .catch(error => displayReportError(error, 'API Import'));
                } else {
                    alert('Please enter an API URL.');
                }
            };
        }

        const csvFileInput = document.getElementById('csvFileInput');
        const csvFileName = document.getElementById('csvFileName');
        const importCsvBtn = document.getElementById('importCsvBtn');
        const excelFileInput = document.getElementById('excelFileInput');
        const excelFileName = document.getElementById('excelFileName');
        const importExcelBtn = document.getElementById('importExcelBtn');
        const jsonFileInput = document.getElementById('jsonFileInput');
        const jsonFileName = document.getElementById('jsonFileName');
        const importJsonBtn = document.getElementById('importJsonBtn');
        const browseFileBtns = document.querySelectorAll('.browse-file-btn');

        browseFileBtns.forEach(button => {
            button.onclick = () => {
                const targetInputId = button.dataset.target;
                const targetInput = document.getElementById(targetInputId);
                if (targetInput) {
                    targetInput.click();
                }
            };
        });

        if (csvFileInput) {
            csvFileInput.onchange = () => {
                if (csvFileInput.files.length > 0) {
                    csvFileName.value = csvFileInput.files[0].name;
                } else {
                    csvFileName.value = 'No CSV file selected';
                }
            };
        }
        if (excelFileInput) {
            excelFileInput.onchange = () => {
                if (excelFileInput.files.length > 0) {
                    excelFileName.value = excelFileInput.files[0].name;
                } else {
                    excelFileName.value = 'No Excel file selected';
                }
            };
        }
        if (jsonFileInput) {
            jsonFileInput.onchange = () => {
                if (jsonFileInput.files.length > 0) {
                    jsonFileName.value = jsonFileInput.files[0].name;
                } else {
                    jsonFileName.value = 'No JSON file selected';
                }
            };
        }

        async function uploadFile(fileInput, actionName) {
            if (!fileInput || fileInput.files.length === 0) {
                alert(`Please select a file to ${actionName}.`);
                return;
            }

            const file = fileInput.files[0]; // Access the first file in the FileList
            const formData = new FormData();
            formData.append('file', file);

            const dataCleaningReportContent = document.getElementById('dataCleaningReportContent');
            if (dataCleaningReportContent) {
                dataCleaningReportContent.innerHTML = `<p class="no-report">Importing ${file.name}... Please wait.</p>`;
            }
            hideCleaningActions();

            try {
                const response = await simulateBackendCall('/api/import/file', formData, actionName);
                console.log(`${actionName} successful:`, response);
                currentDataId = response.data_id; // Ensure currentDataId is updated here
                displayCleaningReport(response);
                updateDataPreview(response.data_preview, response.column_info, `Data imported from ${file.name}. Showing preview.`);
                populateColumnSelect(response.column_info);
                fetchSummaryStatistics(currentDataId); // Fetch stats for new data
                populateFilterDropdowns(response.column_info); // Populate filter dropdowns as well
            } catch (error) {
                console.error(`Error during ${actionName}:`, error);
                displayReportError(error, actionName);
            }
        }

        if (importCsvBtn) {
            importCsvBtn.onclick = () => uploadFile(csvFileInput, 'CSV Import');
        }
        if (importExcelBtn) {
            importExcelBtn.onclick = () => uploadFile(excelFileInput, 'Excel Import');
        }
        if (importJsonBtn) {
            importJsonBtn.onclick = () => uploadFile(jsonFileInput, 'JSON Import');
        }


        if (acceptCleanBtn) {
            acceptCleanBtn.onclick = () => {
                if (currentDataId) {
                    alert(`Dataset (ID: ${currentDataId}) accepted! This version is now ready for analysis.`);
                    hideCleaningActions();
                    // Optionally disable cleaning controls after acceptance
                    if (cleaningActionSelect) cleaningActionSelect.disabled = true;
                    if (applyCleaningBtn) applyCleaningBtn.disabled = true;
                } else {
                    alert('No data has been imported or cleaned yet.');
                }
            };
        }
        if (reviewCleanBtn) { reviewCleanBtn.onclick = () => { alert('Reviewing cleaning suggestions. (This would typically lead to a more detailed cleaning UI)'); hideCleaningActions(); }; }
        if (skipCleanBtn) { skipCleanBtn.onclick = () => { alert('Skipped cleaning. Proceeding with raw data.'); hideCleaningActions(); }; };

        if (cleaningActionSelect) {
            cleaningActionSelect.onchange = () => {
                const selectedAction = cleaningActionSelect.value;
                let requiresColumn = false;

                if (customFillValueGroup) {
                    customFillValueGroup.classList.add('hidden');
                    customFillValueInput.value = '';
                }
                if (winsorizeBoundsGroup) {
                    winsorizeBoundsGroup.classList.add('hidden');
                    winsorizeLowerBound.value = '';
                    winsorizeUpperBound.value = '';
                }

                switch (selectedAction) {
                    case 'dropna_col':
                    case 'fillna_mean':
                    case 'fillna_median':
                    case 'fillna_mode':
                    case 'fillna_ffill':
                    case 'fillna_bfill':
                    case 'set_dtype_numeric':
                    case 'set_dtype_datetime':
                    case 'set_dtype_boolean':
                    case 'set_dtype_categorical':
                    case 'standardize_text_basic':
                    case 'drop_duplicates_col':
                        requiresColumn = true;
                        break;

                    case 'fillna_custom':
                        requiresColumn = true;
                        if (customFillValueGroup) customFillValueGroup.classList.remove('hidden');
                        break;

                    case 'winsorize':
                        requiresColumn = true;
                        if (winsorizeBoundsGroup) {
                            winsorizeBoundsGroup.classList.remove('hidden');
                            winsorizeLowerBound.value = 5;
                            winsorizeUpperBound.value = 95;
                        }
                        break;

                    case 'dropna_all':
                    case 'drop_duplicates_all':
                    default:
                        requiresColumn = false;
                        break;
                }

                if (cleaningColumnSelect) {
                    cleaningColumnSelect.disabled = !requiresColumn;
                    if (!requiresColumn) {
                        cleaningColumnSelect.value = ""; // Clear selection if not needed
                    }
                }
            };
        }

        if (applyCleaningBtn) {
            applyCleaningBtn.onclick = async () => {
                if (!currentDataId) {
                    alert('Please import data first.');
                    return;
                }
                const action = cleaningActionSelect ? cleaningActionSelect.value : '';
                const column = cleaningColumnSelect ? cleaningColumnSelect.value : '';

                if (!action) {
                    alert('Please select a cleaning action.');
                    return;
                }

                const requiresColumnStrict = [
                    'dropna_col', 'drop_duplicates_col', 'fillna_mean', 'fillna_median', 'fillna_mode', 'fillna_ffill', 'fillna_bfill', 'fillna_custom',
                    'set_dtype_numeric', 'set_dtype_datetime', 'set_dtype_boolean', 'set_dtype_categorical',
                    'winsorize', 'standardize_text_basic',
                ];
                if (requiresColumnStrict.includes(action) && !column) {
                    alert('Please select a column for this action.');
                    return;
                }

                let operationPayload = { type: action, column: column }; // Default, will be overridden

                switch (action) {
                    case 'dropna_all':
                        operationPayload = { type: 'dropna', column: null };
                        break;
                    case 'dropna_col':
                        operationPayload = { type: 'dropna', column: column };
                        break;

                    case 'drop_duplicates_all':
                        operationPayload = { type: 'drop_duplicates', column: null };
                        break;
                    case 'drop_duplicates_col':
                        operationPayload = { type: 'drop_duplicates', column: column };
                        break;

                    case 'fillna_mean':
                    case 'fillna_median':
                    case 'fillna_mode':
                    case 'fillna_ffill':
                    case 'fillna_bfill':
                        operationPayload = { type: 'fillna', column: column, method: action.split('_')[1] };
                        break;
                    case 'fillna_custom':
                        const customValue = customFillValueInput ? customFillValueInput.value : '';
                        if (customValue === '') { alert('Please enter a custom fill value.'); return; }
                        operationPayload = { type: 'fillna', column: column, value: customValue };
                        break;

                    case 'set_dtype_numeric':
                    case 'set_dtype_datetime':
                    case 'set_dtype_boolean':
                    case 'set_dtype_categorical':
                        operationPayload = { type: 'set_dtype', column: column, value: action.split('_')[2] };
                        break;

                    case 'winsorize':
                        const lower = parseFloat(winsorizeLowerBound ? winsorizeLowerBound.value : '');
                        const upper = parseFloat(winsorizeUpperBound ? winsorizeUpperBound.value : '');
                        if (isNaN(lower) || isNaN(upper) || lower < 0 || upper > 100 || lower >= upper) {
                            alert('Please enter valid winsorize bounds (e.g., 5 and 95).'); return;
                        }
                        operationPayload = { type: 'winsorize', column: column, lower_bound: lower / 100, upper_bound: upper / 100 };
                        break;

                    case 'standardize_text_basic':
                        operationPayload = { type: 'standardize_text', column: column };
                        break;

                    default:
                        alert(`Unhandled cleaning action: ${action}`);
                        return;
                }

                try {
                    const response = await simulateBackendCall('/api/data/clean', { data_id: currentDataId, operations: [operationPayload] }, 'Apply Cleaning');
                    console.log('Cleaning applied:', response);
                    currentDataId = response.data_id; // Ensure currentDataId is updated here
                    displayCleaningReport(response);
                    updateDataPreview(response.data_preview, response.column_info, "Data cleaned. Showing preview.");
                    populateColumnSelect(response.column_info);
                    fetchSummaryStatistics(currentDataId); // Fetch stats for cleaned data
                    populateFilterDropdowns(response.column_info); // Update filter dropdowns as well
                } catch (error) {
                    displayReportError(error, 'Apply Cleaning');
                }
            };
        }

        if (refreshDataBtn) {
            refreshDataBtn.onclick = async () => {
                if (!currentDataId) {
                    alert('No data has been imported yet to refresh.');
                    return;
                }
                try {
                    const previewResponse = await simulateBackendCall('/api/data/preview', { data_id: currentDataId }, 'Refresh Data Preview');
                    updateDataPreview(previewResponse.data_preview, previewResponse.column_info, "Data preview refreshed.");
                    populateColumnSelect(previewResponse.column_info);
                    populateFilterDropdowns(previewResponse.column_info); // Update filter dropdowns

                    const detectResponse = await simulateBackendCall('/api/data/detect-issues', { data_id: currentDataId }, 'Refresh Cleaning Report');
                    displayCleaningReport(detectResponse);

                    fetchSummaryStatistics(currentDataId);
                } catch (error) {
                    displayReportError(error, 'Refresh Data');
                }
            };
        }

        // Custom Code Execution Event Listener
        if (executeCustomCodeBtn) {
            executeCustomCodeBtn.onclick = async () => {
                if (!currentDataId) {
                    alert('Please import data first before executing custom code.');
                    return;
                }

                const code = customCodeArea ? customCodeArea.value : '';
                const language = codeLanguageSelect ? codeLanguageSelect.value : '';

                if (!code.trim()) {
                    alert('Please enter some code to execute.');
                    return;
                }
                if (language !== 'python') {
                    codeOutput.textContent = 'Error: Only Python execution is currently supported.';
                    codeOutput.style.color = '#F44336';
                    return;
                }

                codeOutput.textContent = `Executing ${language} code...`;
                codeOutput.style.color = '#c0c0c0';

                try {
                    // Direct fetch call because this endpoint updates data_id and requires specific handling
                    const response = await fetch('http://127.0.0.1:8000/api/execute-code/python', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            data_id: currentDataId,
                            code: code,
                            language: language
                        })
                    });

                    const result = await response.json();

                    if (response.ok && result.success) {
                        let output = `--- Code Output ---\n${result.stdout || ''}`;
                        if (result.stderr) {
                            output += `\n--- Standard Error ---\n${result.stderr}`;
                            codeOutput.style.color = '#FFC107'; // Warning color for stderr
                        } else {
                            codeOutput.style.color = '#4CAF50'; // Success color
                        }
                        codeOutput.textContent = output;

                        alert(result.message);

                        // If the backend returned a new data_id, update it
                        if (result.data_id) {
                            currentDataId = result.data_id;
                        }

                        // Refresh data preview, cleaning report, and summary statistics after successful execution
                        if (currentDataId) {
                           const previewResponse = await simulateBackendCall('/api/data/preview', { data_id: currentDataId }, 'Refresh Data Preview after custom code');
                           updateDataPreview(previewResponse.data_preview, previewResponse.column_info, "Data preview refreshed after custom code.");
                           populateColumnSelect(previewResponse.column_info);
                           populateFilterDropdowns(previewResponse.column_info);
                           fetchSummaryStatistics(currentDataId);
                           const detectResponse = await simulateBackendCall('/api/data/detect-issues', { data_id: currentDataId }, 'Refresh Cleaning Report after custom code');
                           displayCleaningReport(detectResponse);
                        }

                    } else {
                        // Handle server-side errors
                        codeOutput.textContent = `Error: ${result.message}\n--- Standard Output ---\n${result.stdout || ''}\n--- Standard Error ---\n${result.stderr || ''}`;
                        codeOutput.style.color = '#F44336'; // Error color
                        alert(`Failed to execute code: ${result.message}`);

                        // Restore previous data preview on code execution error
                         if (currentDataId) {
                           const previewResponse = await simulateBackendCall('/api/data/preview', { data_id: currentDataId }, 'Restore Data Preview on code error');
                           updateDataPreview(previewResponse.data_preview, previewResponse.column_info, "Data preview reverted to previous state due to code error.");
                           populateColumnSelect(previewResponse.column_info);
                           populateFilterDropdowns(previewResponse.column_info);
                           fetchSummaryStatistics(currentDataId);
                        }
                    }
                } catch (error) {
                    // Handle network or unexpected client-side errors during fetch
                    console.error('Error executing custom code (network/unexpected):', error);
                    codeOutput.textContent = `An unexpected error occurred while communicating with the server: ${error.message}`;
                    codeOutput.style.color = '#F44336';
                    alert(`An unexpected error occurred: ${error.message}`);

                    // Restore previous data preview on network error
                     if (currentDataId) {
                        const previewResponse = await simulateBackendCall('/api/data/preview', { data_id: currentDataId }, 'Restore Data Preview on code network error');
                        updateDataPreview(previewResponse.data_preview, previewResponse.column_info, "Data preview reverted to previous state due to network error.");
                        populateColumnSelect(previewResponse.column_info);
                        populateFilterDropdowns(previewResponse.column_info);
                        fetchSummaryStatistics(currentDataId);
                    }
                }
            };
        } // <--- The Custom Code block ends here.


        // Data Export Elements
        const exportFormatSelect = document.getElementById('exportFormatSelect');
        const exportFileNameInput = document.getElementById('exportFileNameInput');
        const exportDataBtn = document.getElementById('exportDataBtn');
        const exportMessage = document.getElementById('exportMessage'); // Get a reference to the message element


        if (exportDataBtn) {
            exportDataBtn.onclick = async () => {
                if (!currentDataId) {
                    alert('Please import data first before exporting.');
                    if (exportMessage) exportMessage.textContent = 'Error: No data loaded to export.';
                    return;
                }

                const format = exportFormatSelect ? exportFormatSelect.value : 'csv';
                let fileName = exportFileNameInput ? exportFileNameInput.value.trim() : `econometrix_export_${currentDataId}`;
                // Ensure filename has an extension if user didn't provide one
                if (!fileName.includes('.') || fileName.split('.').pop().length > 4) { // Simple check for extension
                    fileName = `${fileName}.${format}`;
                }


                if (exportMessage) exportMessage.textContent = `Preparing to export data as ${format.toUpperCase()}...`;
                console.log(`Exporting data_id: ${currentDataId}, format: ${format}, filename: ${fileName}`);

                try {
                    const response = await fetch(`http://127.0.0.1:8000/api/data/export`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            data_id: currentDataId,
                            format: format,
                            file_name: fileName
                        })
                    });

                    if (!response.ok) {
                        // Attempt to read JSON error body for more detail
                        let errorDetails = 'Unknown error.';
                        try {
                            const errorBody = await response.json();
                            errorDetails = errorBody.detail || errorBody.message || errorDetails;
                        } catch (jsonParseError) {
                            // If not JSON, just take raw text or default
                            const textBody = await response.text();
                            errorDetails = textBody || errorDetails;
                        }
                        throw new Error(`Failed to export data. Status: ${response.status}. Details: ${errorDetails}`);
                    }

                    // Get filename from Content-Disposition header, fallback to client-generated
                    const contentDisposition = response.headers.get('Content-Disposition');
                    let suggestedFileName = fileName; // Default to the client-generated filename
                    if (contentDisposition) {
                        const fileNameMatch = contentDisposition.match(/filename\*?=(?:UTF-8'')?([^;]+)/i);
                        if (fileNameMatch && fileNameMatch[1]) {
                            // Decode URI component to handle UTF-8 filenames correctly
                            suggestedFileName = decodeURIComponent(fileNameMatch[1]);
                        }
                    }

                    const blob = await response.blob();
                    const url = window.URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.style.display = 'none';
                    a.href = url;
                    a.download = suggestedFileName; // Use the suggested filename from backend or client
                    document.body.appendChild(a);
                    a.click();
                    window.URL.revokeObjectURL(url); // Clean up the URL object
                    if (exportMessage) exportMessage.textContent = `Data exported successfully as "${suggestedFileName}".`;
                    console.log(`Exported file: ${suggestedFileName}`);
                } catch (error) {
                    console.error('Error exporting data:', error);
                    if (exportMessage) exportMessage.textContent = `Error exporting data: ${error.message}`;
                    alert(`Failed to export data: ${error.message}`);
                }
            };
        } // <--- The Data Export block ends here.
    }

    /**
     * Fetches and updates summary statistics.
     * @param {string} dataId - The ID of the current dataset.
     */
    async function fetchSummaryStatistics(dataId) {
        if (!dataId) {
            console.warn("fetchSummaryStatistics called with no data ID. Skipping.");
            const summaryStatsMessage = document.getElementById('summaryStatsMessage');
            if (summaryStatsMessage) {
                summaryStatsMessage.textContent = 'No data loaded to calculate summary statistics.';
                document.getElementById('summaryStatsTable')?.classList.add('hidden');
            }
            return;
        }
        console.log(`Fetching summary statistics for Data ID: ${dataId}`);
        const summaryStatsMessage = document.getElementById('summaryStatsMessage');
        if (summaryStatsMessage) {
            summaryStatsMessage.textContent = 'Loading summary statistics...';
            document.getElementById('summaryStatsTable')?.classList.add('hidden'); // Hide table while loading
        }
        try {
            const response = await simulateBackendCall('/api/data/summary-statistics', { data_id: dataId }, 'Fetch Summary Statistics');
            updateSummaryStatistics(response.summary_statistics);
        } catch (error) {
            console.error("Error fetching summary statistics:", error);
            if (summaryStatsMessage) summaryStatsMessage.textContent = `Error loading summary statistics: ${error.message}`;
            document.getElementById('summaryStatsTable')?.classList.add('hidden');
        }
    }


    /**
     * Updates the UI with summary statistics.
     * @param {Array<object>} stats - Array of column statistics.
     */
    function updateSummaryStatistics(stats) {
        const summaryStatsTable = document.getElementById('summaryStatsTable');
        const summaryStatsMessage = document.getElementById('summaryStatsMessage');

        if (!summaryStatsTable || !summaryStatsMessage) return;

        if (stats && stats.length > 0) {
            let tableHtml = `
                <div class="commentary">
                    <p>This table provides descriptive summary statistics for each numeric column in your dataset. These statistics offer insights into the central tendency, dispersion, and shape of the data distribution.</p>
                    <ul>
                        <li><strong>Count:</strong> The number of non-missing observations for the column.</li>
                        <li><strong>Mean:</strong> The average value; sensitive to outliers.</li>
                        <li><strong>Std Dev:</strong> Standard Deviation, a measure of the spread or dispersion of the data around the mean.</li>
                        <li><strong>Min:</strong> The smallest value in the column.</li>
                        <li><strong>25% (Q1):</strong> The first quartile; 25% of the data falls below this value.</li>
                        <li><strong>50% (Median):</strong> The middle value (second quartile); 50% of the data falls below this value. Less sensitive to outliers than the mean.</li>
                        <li><strong>75% (Q3):</strong> The third quartile; 75% of the data falls below this value.</li>
                        <li><strong>Max:</strong> The largest value in the column.</li>
                        <li><strong>Variance:</strong> The average of the squared differences from the mean, indicating the spread of the data. (Std Dev squared).</li>
                        <li><strong>Skewness:</strong> Measures the asymmetry of the probability distribution of a real-valued random variable about its mean.
                            <ul>
                                <li>Positive skewness: Tail on the right, mean > median.</li>
                                <li>Negative skewness: Tail on the left, mean < median.</li>
                                <li>Zero skewness: Symmetrical distribution (e.g., normal distribution).</li>
                            </ul>
                        </li>
                        <li><strong>Kurtosis:</strong> Measures the "tailedness" of the probability distribution of a real-valued random variable.
                            <ul>
                                <li>High kurtosis: More outliers or heavier tails (leptokurtic).</li>
                                <li>Low kurtosis: Fewer outliers or lighter tails (platykurtic).</li>
                                <li>Mesokurtic (e.g., normal distribution): Kurtosis ≈ 0 (excess kurtosis).</li>
                            </ul>
                        </li>
                    </ul>
                </div>
                <thead>
                    <tr>
                        <th>Column</th>
                        <th>Count</th>
                        <th>Mean</th>
                        <th>Std Dev</th>
                        <th>Min</th>
                        <th>25% (Q1)</th>
                        <th>50% (Median)</th>
                        <th>75% (Q3)</th>
                        <th>Max</th>
                        <th>Variance</th>
                        <th>Skewness</th>
                        <th>Kurtosis</th>
                    </tr>
                </thead>
                <tbody>
            `;

            stats.forEach(colStats => {
                tableHtml += `
                    <tr>
                        <td>${colStats.column}</td>
                        <td>${colStats.count !== null ? colStats.count : 'N/A'}</td>
                        <td>${colStats.mean !== null ? colStats.mean.toFixed(2) : 'N/A'}</td>
                        <td>${colStats.std !== null ? colStats.std.toFixed(2) : 'N/A'}</td>
                        <td>${colStats.min !== null ? colStats.min.toFixed(2) : 'N/A'}</td>
                        <td>${colStats['25%'] !== null ? colStats['25%'].toFixed(2) : 'N/A'}</td>
                        <td>${colStats['50%'] !== null ? colStats['50%'].toFixed(2) : 'N/A'}</td>
                        <td>${colStats['75%'] !== null ? colStats['75%'].toFixed(2) : 'N/A'}</td>
                        <td>${colStats.max !== null ? colStats.max.toFixed(2) : 'N/A'}</td>
                        <td>${colStats.variance !== null ? colStats.variance.toFixed(2) : 'N/A'}</td>
                        <td>${colStats.skewness !== null ? colStats.skewness.toFixed(2) : 'N/A'}</td>
                        <td>${colStats.kurtosis !== null ? colStats.kurtosis.toFixed(2) : 'N/A'}</td>
                    </tr>
                `;
            });
            tableHtml += `</tbody>`;

            summaryStatsTable.innerHTML = tableHtml; // Replace content of the table
            summaryStatsTable.classList.remove('hidden');
            summaryStatsMessage.classList.add('hidden');
        } else {
            summaryStatsTable.classList.add('hidden');
            summaryStatsMessage.classList.remove('hidden');
            summaryStatsMessage.textContent = 'No numeric data available for summary statistics or data is empty.';
        }
    }


    /**
     * Fetches and updates the correlation matrix.
     * @param {string} dataId - The ID of the current dataset.
     */
    async function fetchCorrelationMatrix(dataId) {
        const correlationMatrixTable = document.getElementById('correlationMatrixTable');
        const correlationMatrixMessage = document.getElementById('correlationMatrixMessage');

        if (!correlationMatrixTable || !correlationMatrixMessage) return;

        correlationMatrixTable.classList.add('hidden');
        correlationMatrixMessage.classList.remove('hidden');
        correlationMatrixMessage.textContent = 'Calculating correlation matrix...';

        if (!dataId) {
            correlationMatrixMessage.textContent = 'No data loaded to calculate correlation matrix.';
            return;
        }

        try {
            const response = await simulateBackendCall('/api/statistics/correlation-matrix', { data_id: dataId }, 'Fetch Correlation Matrix');
            console.log("Raw Correlation Matrix Data from Backend:", response.correlation_matrix);
            updateCorrelationMatrix(response.correlation_matrix);
        } catch (error) {
            console.error("Error fetching correlation matrix:", error);
            correlationMatrixMessage.textContent = `Error calculating correlation matrix: ${error.message}`;
            correlationMatrixTable.classList.add('hidden');
        }
    }

    /**
     * Updates the UI with the correlation matrix.
     * @param {object} correlationMatrixData - The correlation matrix data from the backend.
     */
    function updateCorrelationMatrix(correlationMatrixData) {
        console.log("Updating Correlation Matrix with data:", correlationMatrixData);
        const correlationMatrixTable = document.getElementById('correlationMatrixTable');
        const correlationMatrixMessage = document.getElementById('correlationMatrixMessage');

        if (!correlationMatrixTable || !correlationMatrixMessage) return;

        if (typeof correlationMatrixData !== 'object' || correlationMatrixData === null || Object.keys(correlationMatrixData).length === 0) {
            correlationMatrixTable.classList.add('hidden');
            correlationMatrixMessage.classList.remove('hidden');
            correlationMatrixMessage.textContent = 'No numeric columns or correlation data available for display.';
            return;
        }

        let tableHtml = `
            <div class="commentary">
                <p>A correlation matrix shows the correlation coefficients between multiple numeric variables. Each cell represents the correlation between two variables, ranging from -1 to +1.</p>
                <ul>
                    <li><strong>+1:</strong> Perfect positive correlation (variables move in the same direction).</li>
                    <li><strong>-1:</strong> Perfect negative correlation (variables move in opposite directions).</li>
                    <li><strong>0:</strong> No linear correlation.</li>
                </ul>
                <p>Absolute values closer to 1 indicate stronger relationships.</p>
            </div>
            <thead>
                <tr id="correlationMatrixTableHeaders">
                    <th></th> <!-- Corner for row labels -->
                </tr>
            </thead>
            <tbody id="correlationMatrixTableBody">
            </tbody>
        `;

        correlationMatrixTable.innerHTML = tableHtml; // Set initial structure with commentary

        const tableHeaders = document.getElementById('correlationMatrixTableHeaders');
        const tableBody = document.getElementById('correlationMatrixTableBody');


        const columnNames = Object.keys(correlationMatrixData);
        console.log("Extracted Column Names for Correlation Matrix:", columnNames);

        // Add column headers (excluding the blank corner)
        columnNames.forEach(colName => {
            const th = document.createElement('th');
            th.textContent = colName;
            tableHeaders.appendChild(th);
        });


        columnNames.forEach(rowName => {
            const tr = document.createElement('tr');

            const rowLabelTd = document.createElement('td');
            rowLabelTd.textContent = rowName;
            tr.appendChild(rowLabelTd);

            columnNames.forEach(colName => {
                const tdValue = document.createElement('td');
                const rowData = correlationMatrixData[rowName];
                let value = 'N/A';
                if (rowData && typeof rowData === 'object' && rowData[colName] !== null && rowData[colName] !== undefined) {
                    value = parseFloat(rowData[colName]).toFixed(2); // Format to 2 decimal places
                }
                tdValue.textContent = value;
                tr.appendChild(tdValue);
            });
            tableBody.appendChild(tr);
        });

        correlationMatrixTable.classList.remove('hidden');
        correlationMatrixMessage.classList.add('hidden');
    }

    /**
     * Displays OLS Regression results.
     * @param {object} results - The OLS regression results from the backend.
     */
    function displayOlsResults(results) {
        const olsResultsArea = document.getElementById('olsResultsArea');
        if (!olsResultsArea) return;

        if (results.error) {
            olsResultsArea.innerHTML = `<p style="color: #F44336;">Error: ${results.error}</p>`;
            return;
        }

        const rSquared = results.r_squared;
        const adjRSquared = results.adj_r_squared;
        const fPValue = results.f_pvalue;

        let rSquaredCommentary = '';
        if (rSquared !== null && rSquared !== undefined) {
            rSquaredCommentary = `The R-squared value of ${rSquared.toFixed(4)} indicates that approximately ${ (rSquared * 100).toFixed(2) }% of the variance in the dependent variable (<strong>${results.dependent_var}</strong>) is explained by the independent variables in this model. A higher R-squared suggests a better fit, but it's important not to over-interpret. It doesn't confirm causality or model correctness on its own.`;
        }

        let adjRSquaredCommentary = '';
        if (adjRSquared !== null && adjRSquared !== undefined) {
            adjRSquaredCommentary = `The Adjusted R-squared (${adjRSquared.toFixed(4)}) is similar to R-squared but accounts for the number of predictors in the model. It's often preferred when comparing models with different numbers of independent variables, as it penalizes the addition of unnecessary predictors that do not significantly improve the model.`;
        }

        let fStatisticCommentary = '';
        if (fPValue !== null && fPValue !== undefined) {
            if (fPValue < 0.01) {
                fStatisticCommentary = `The F-statistic (${results.f_statistic !== null && results.f_statistic !== undefined ? results.f_statistic.toFixed(2) : 'N/A'}) with a p-value of ${results.f_pvalue.toExponential(3)} suggests that the overall regression model is statistically significant at the 1% level. This means that at least one of the independent variables is useful in predicting the dependent variable, or that the model as a whole has significant explanatory power.`;
            } else if (fPValue < 0.05) {
                fStatisticCommentary = `The F-statistic (${results.f_statistic !== null && results.f_statistic !== undefined ? results.f_statistic.toFixed(2) : 'N/A'}) with a p-value of ${results.f_pvalue.toExponential(3)} suggests that the overall regression model is statistically significant at the 5% level. This indicates that the independent variables, as a group, contribute significantly to explaining the variation in the dependent variable.`;
            } else {
                fStatisticCommentary = `The F-statistic (${results.f_statistic !== null && results.f_statistic !== undefined ? results.f_statistic.toFixed(2) : 'N/A'}) with a p-value of ${results.f_pvalue.toExponential(3)} suggests that the overall regression model is not statistically significant at common levels (e.g., 5% or 1%). This implies that the independent variables, as a group, do not significantly explain the variation in the dependent variable.`;
            }
        }


        let html = `
            <h4>OLS Regression Summary</h4>
            <div class="commentary">
                <p>This section provides key metrics about the overall fit and significance of your Ordinary Least Squares (OLS) regression model. OLS aims to find the line of best fit that minimizes the sum of the squared residuals between observed and predicted values.</p>
                <ul>
                    <li><strong>Dependent Variable (Y):</strong> The variable you are trying to predict or explain (e.g., stock price, sales).</li>
                    <li><strong>Independent Variables (X):</strong> The variables used to predict the dependent variable (e.g., interest rates, advertising spend).</li>
                </ul>
            </div>
            <table>
                <thead>
                    <tr><th colspan="2">Overall Statistics</th></tr>
                </thead>
                <tbody>
                    <tr><td>R-squared:</td><td>${rSquared !== null && rSquared !== undefined ? rSquared.toFixed(4) : 'N/A'}</td></tr>
                    <tr class="commentary-row"><td colspan="2" class="commentary">${rSquaredCommentary}</td></tr>
                    <tr><td>Adj. R-squared:</td><td>${adjRSquared !== null && adjRSquared !== undefined ? adjRSquared.toFixed(4) : 'N/A'}</td></tr>
                    <tr class="commentary-row"><td colspan="2" class="commentary">${adjRSquaredCommentary}</td></tr>
                    <tr><td>F-statistic:</td><td>${results.f_statistic !== null && results.f_statistic !== undefined ? results.f_statistic.toFixed(2) : 'N/A'}</td></tr>
                    <tr><td>Prob (F-statistic):</td><td>${fPValue !== null && fPValue !== undefined ? fPValue.toExponential(3) : 'N/A'}</td></tr>
                    <tr class="commentary-row"><td colspan="2" class="commentary">${fStatisticCommentary}</td></tr>
                    <tr><td>No. Observations:</td><td>${results.n_observations !== null && results.n_observations !== undefined ? results.n_observations : 'N/A'}</td></tr>
                    <tr><td>Dependent Var:</td><td>${results.dependent_var || 'N/A'}</td></tr>
                </tbody>
            </table>

            <h4 style="margin-top: 20px;">Coefficients</h4>
            <div class="commentary">
                <p>This table shows the estimated effect of each independent variable on the dependent variable, along with their statistical significance.</p>
                <ul>
                    <li><strong>Coefficient:</strong> Represents the change in the dependent variable for a one-unit change in the independent variable, holding all other variables constant. A positive coefficient indicates a direct relationship, while a negative coefficient indicates an inverse relationship.</li>
                    <li><strong>Std. Error:</strong> Measures the precision of the coefficient estimate. Smaller values indicate more precise estimates.</li>
                    <li><strong>t-value:</strong> The ratio of the coefficient to its standard error. Used to test if the coefficient is significantly different from zero. A larger absolute t-value (further from zero) typically means a more significant coefficient.</li>
                    <li><strong>P-value:</strong> The probability of observing a t-value as extreme as, or more extreme than, the one calculated, assuming the true coefficient is zero (i.e., no effect). A small P-value (e.g., < 0.05) indicates that the coefficient is statistically significant.</li>
                </ul>
            </div>
            <table>
                <thead>
                    <tr>
                        <th>Variable</th>
                        <th>Coefficient</th>
                        <th>Std. Error</th>
                        <th>t-value</th>
                        <th>P-value</th>
                    </tr>
                </thead>
                <tbody>
        `;

        for (const [variable, stats] of Object.entries(results.coefficients)) {
            const pValue = stats.p_value;
            let pValueComment = '';
            let significanceStar = '';

            if (pValue !== null && pValue !== undefined) {
                if (pValue < 0.01) {
                    significanceStar = '***';
                    pValueComment = `Very highly statistically significant (p < 0.01).`;
                } else if (pValue < 0.05) {
                    significanceStar = '**';
                    pValueComment = `Statistically significant (p < 0.05).`;
                } else if (pValue < 0.10) {
                    significanceStar = '*';
                    pValueComment = `Moderately statistically significant (p < 0.10).`;
                } else {
                    pValueComment = `Not statistically significant at common levels (p > 0.10).`;
                }
            }

            html += `
                <tr>
                    <td>${variable}</td>
                    <td>${stats.coefficient !== null && stats.coefficient !== undefined ? stats.coefficient.toFixed(4) : 'N/A'}</td>
                    <td>${stats.std_err !== null && stats.std_err !== undefined ? stats.std_err.toFixed(4) : 'N/A'}</td>
                    <td>${stats.t_value !== null && stats.t_value !== undefined ? stats.t_value.toFixed(3) : 'N/A'}</td>
                    <td>${pValue !== null && pValue !== undefined ? pValue.toExponential(3) : 'N/A'} ${significanceStar}</td>
                </tr>
                <tr class="commentary-row"><td colspan="5" class="commentary">
                    <strong>Interpretation for ${variable}:</strong> ${
                        variable === 'Intercept' || variable === 'const'
                            ? `The intercept of ${stats.coefficient !== null && stats.coefficient !== undefined ? stats.coefficient.toFixed(4) : 'N/A'} represents the expected value of the dependent variable when all independent variables are zero. This term accounts for the baseline level of the dependent variable. ${pValueComment}`
                            : `A one-unit increase in <strong>${variable}</strong> is associated with an estimated ${stats.coefficient !== null && stats.coefficient !== undefined ? stats.coefficient.toFixed(4) : 'N/A'} change in <strong>${results.dependent_var}</strong>, holding all other independent variables constant. This indicates the isolated impact of this variable on the dependent variable. ${pValueComment}`
                    }
                </td></tr>
            `;
        }

        html += `
                </tbody>
            </table>
            <div class="commentary">
                <p><strong>Significance Levels:</strong></p>
                <ul>
                    <li>***: p < 0.01 (Very Highly Significant)</li>
                    <li>**: p < 0.05 (Highly Significant)</li>
                    <li>*: p < 0.10 (Moderately Significant)</li>
                </ul>
                <p><strong>Note:</strong> Statistical significance does not imply practical significance or causality. Always consider the context, theory, and potential for omitted variables or misspecification.</p>
            </div>
        `;
        olsResultsArea.innerHTML = html;
    }

    /**
     * Displays ARIMA Model results.
     * @param {object} results - The ARIMA model results from the backend.
     */
    function displayArimaResults(results) {
        const arimaResultsArea = document.getElementById('arimaResultsArea');
        if (!arimaResultsArea) return;

        if (results.error) {
            arimaResultsArea.innerHTML = `<p style="color: #F44336;">Error: ${results.error}</p>`;
            return;
        }

        const logLikelihood = results.log_likelihood;
        const aic = results.aic;
        const bic = results.bic;

        let aicBicCommentary = '';
        if (aic !== null && aic !== undefined && bic !== null && bic !== undefined) {
            aicBicCommentary = `AIC (${aic.toFixed(2)}) and BIC (${bic.toFixed(2)}) are information criteria used to compare different ARIMA models. Lower values generally indicate a better model fit while penalizing models with more parameters (complexity). BIC typically penalizes complexity more heavily than AIC, favoring simpler models.`;
        } else if (aic !== null && aic !== undefined) {
            aicBicCommentary = `AIC (${aic.toFixed(2)}) is a measure of model fit that balances goodness of fit with model complexity. Lower AIC values are preferred when comparing models, as they suggest a better balance between fit and parsimony.`;
        } else if (bic !== null && bic !== undefined) {
            aicBicCommentary = `BIC (${bic.toFixed(2)}) is a measure of model fit that balances goodness of fit with model complexity, with a stronger penalty for more parameters than AIC. Lower BIC values are preferred for model selection.`;
        }


        let html = `
            <h4>ARIMA Model Summary: (${results.series_name || 'N/A'})</h4>
            <div class="commentary">
                <p>This section summarizes the key statistics for your ARIMA model (AutoRegressive Integrated Moving Average). ARIMA models are a class of statistical models for analyzing and forecasting time series data.</p>
                <ul>
                    <li><strong>ARIMA Order (p, d, q):</strong> These three integer parameters describe the core components of the ARIMA model:
                        <ul>
                            <li><strong>p (Autoregressive order):</strong> Represents the number of lag observations included in the model. An AR(p) component indicates that the current value of the series depends linearly on its own previous p values.</li>
                            <li><strong>d (Differencing order):</strong> Represents the number of times the raw observations are differenced. Differencing is used to make the time series stationary (remove trends or seasonality) by subtracting the previous observation from the current one.</li>
                            <li><strong>q (Moving Average order):</strong> Represents the number of lagged forecast errors included in the model. An MA(q) component indicates that the current value of the series depends linearly on the previous q forecast errors.</li>
                        </ul>
                    </li>
                </ul>
            </div>
            <table>
                <thead>
                    <tr><th colspan="2">Model Statistics</th></tr>
                </thead>
                <tbody>
                    <tr><td>ARIMA Order (p, d, q):</td><td>(${results.p !== null ? results.p : 'N/A'}, ${results.d !== null ? results.d : 'N/A'}, ${results.q !== null ? results.q : 'N/A'})</td></tr>
                    <tr><td>Log Likelihood:</td><td>${logLikelihood !== null ? logLikelihood.toFixed(4) : 'N/A'}</td></tr>
                    <tr class="commentary-row"><td colspan="2" class="commentary">The Log Likelihood (${logLikelihood !== null ? logLikelihood.toFixed(4) : 'N/A'}) is a measure of how well the model fits the data. A higher log-likelihood generally indicates a better fit, but it doesn't penalize model complexity.</td></tr>
                    <tr><td>AIC:</td><td>${aic !== null ? aic.toFixed(2) : 'N/A'}</td></tr>
                    <tr><td>BIC:</td><td>${bic !== null ? bic.toFixed(2) : 'N/A'}</td></tr>
                    <tr class="commentary-row"><td colspan="2" class="commentary">${aicBicCommentary}</td></tr>
                    <tr><td>No. Observations:</td><td>${results.n_observations !== null ? results.n_observations : 'N/A'}</td></tr>
                </tbody>
            </table>

            <h4 style="margin-top: 20px;">Coefficients</h4>
            <div class="commentary">
                <p>This table displays the estimated coefficients for the AR (Autoregressive) and MA (Moving Average) terms, along with a constant if included, and their statistical significance. These coefficients quantify the strength and direction of the relationships within the time series.</p>
                <ul>
                    <li><strong>Coefficient:</strong> Represents the estimated impact of the associated AR or MA term on the series. For AR terms, it shows how past values influence the present. For MA terms, it shows how past forecast errors influence the present.</li>
                    <li><strong>Std. Error:</strong> Measures the precision of the coefficient estimate. Smaller values indicate more precise estimates.</li>
                    <li><strong>t-value:</strong> Used to test if the coefficient is significantly different from zero. A larger absolute t-value typically means a more significant coefficient.</li>
                    <li><strong>P-value:</strong> The probability of observing this t-value if the true coefficient were zero. Small P-values (e.g., < 0.05) indicate that the coefficient is statistically significant.</li>
                </ul>
            </div>
            <table>
                <thead>
                    <tr>
                        <th>Variable</th>
                        <th>Coefficient</th>
                        <th>Std. Error</th>
                        <th>t-value</th>
                        <th>P-value</th>
                    </tr>
                </thead>
                <tbody>
        `;

        if (results.coefficients && Object.keys(results.coefficients).length > 0) {
            for (const [variable, stats] of Object.entries(results.coefficients)) {
                const pValue = stats.p_value;
                let pValueComment = '';
                let significanceStar = '';

                if (pValue !== null && pValue !== undefined) {
                    if (pValue < 0.01) {
                        significanceStar = '***';
                        pValueComment = `Very highly significant (p < 0.01).`;
                    } else if (pValue < 0.05) {
                        significanceStar = '**';
                        pValueComment = `Highly significant (p < 0.05).`;
                    } else if (pValue < 0.10) {
                        significanceStar = '*';
                        pValueComment = `Moderately significant (p < 0.10).`;
                    } else {
                        pValueComment = `Not statistically significant at common levels (p > 0.10).`;
                    }
                }

                let interpretation = '';
                if (variable.startsWith('ar.L')) {
                    interpretation = `The coefficient for the Autoregressive (AR) term (${variable}) suggests that the current value of the series is influenced by its own past values at this specific lag. A positive coefficient means past high values predict current high values, and vice versa. ${pValueComment}`;
                } else if (variable.startsWith('ma.L')) {
                    interpretation = `The coefficient for the Moving Average (MA) term (${variable}) indicates that the current value of the series is influenced by past forecast errors at this specific lag. It models the dependency between an observation and a residual error from a moving average model applied to lagged observations. ${pValueComment}`;
                } else if (variable === 'Intercept' || variable === 'const') {
                    interpretation = `The intercept (constant) of ${stats.coefficient !== null ? stats.coefficient.toFixed(4) : 'N/A'} represents the baseline value of the series when all AR and MA effects are zero. It's the expected value of the stationary series. ${pValueComment}`;
                } else {
                    interpretation = `The coefficient for ${variable} is ${stats.coefficient !== null ? stats.coefficient.toFixed(4) : 'N/A'}. This is a general coefficient for a term in the model. ${pValueComment}`;
                }


                html += `
                    <tr>
                        <td>${variable}</td>
                        <td>${stats.coefficient !== null ? stats.coefficient.toFixed(4) : 'N/A'}</td>
                        <td>${stats.std_err !== null ? stats.std_err.toFixed(4) : 'N/A'}</td>
                        <td>${stats.t_value !== null ? stats.t_value.toFixed(3) : 'N/A'}</td>
                        <td>${pValue !== null ? pValue.toExponential(3) : 'N/A'} ${significanceStar}</td>
                    </tr>
                    <tr class="commentary-row"><td colspan="5" class="commentary">
                        <strong>Interpretation for ${variable}:</strong> ${interpretation}
                    </td></tr>
                `;
            }
        } else {
            html += `<tr><td colspan="5">No coefficients to display. This may occur if the model orders (p,d,q) are all zero or if fitting failed or did not converge.</td></tr>`;
        }


        html += `
                </tbody>
            </table>
            <div class="commentary">
                <p><strong>Significance Levels:</strong></p>
                <ul>
                    <li>***: p < 0.01 (Very Highly Significant)</li>
                    <li>**: p < 0.05 (Highly Significant)</li>
                    <li>*: p < 0.10 (Moderately Significant)</li>
                </ul>
                <p><strong>Note:</strong> Proper ARIMA model selection involves diagnostic checks (e.g., residuals analysis, ACF/PACF plots) which are not explicitly shown here but are crucial for validating the model's assumptions and ensuring the model adequately captures the time series dynamics. The 'd' order choice is especially important for achieving stationarity.</p>
            </div>
        `;
        arimaResultsArea.innerHTML = html;
    }

    /**
     * Displays Augmented Dickey-Fuller (ADF) Test results.
     * @param {object} results - The ADF test results from the backend.
     */
    function displayUnitRootTestResults(results) {
        const unitRootResultsArea = document.getElementById('unitRootResultsArea');
        if (!unitRootResultsArea) return;

        if (results.error) {
            unitRootResultsArea.innerHTML = `<p style="color: #F44336;">Error: ${results.error}</p>`;
            return;
        }

        const testStat = results.test_statistic;
        const pValue = results.p_value;
        const criticalValues = results.critical_values;
        const interpretation = results.interpretation;

        let html = `
            <h4>Augmented Dickey-Fuller (ADF) Test Results for ${results.series_name || 'N/A'}</h4>
            <div class="commentary">
                <p>The Augmented Dickey-Fuller (ADF) test is a type of unit root test used to determine if a time series is stationary. A stationary time series has statistical properties (like mean, variance, and autocorrelation) that do not change over time. Stationarity is a critical assumption for many time series models like ARIMA.</p>
                <ul>
                    <li><strong>Null Hypothesis (H0):</strong> The time series has a unit root (is non-stationary). This implies the series exhibits a random walk behavior and has a trend.</li>
                    <li><strong>Alternative Hypothesis (H1):</strong> The time series does not have a unit root (is stationary). This means the series is mean-reverting and fluctuates around a constant mean.</li>
                </ul>
                <p><strong>Interpretation Rule:</strong> To reject the null hypothesis (and conclude stationarity), the P-value must be less than your chosen significance level (commonly 0.01, 0.05, or 0.10), OR the Test Statistic must be *more negative* than the critical values at the chosen significance levels.</p>
            </div>
            <table>
                <tbody>
                    <tr><td>Test Statistic:</td><td>${testStat !== null ? testStat.toFixed(4) : 'N/A'}</td></tr>
                    <tr><td>P-value:</td><td>${pValue !== null ? pValue.toExponential(3) : 'N/A'}</td></tr>
                    <tr><td>Number of Lags Used:</td><td>${results.n_lags !== null ? results.n_lags : 'N/A'}</td></tr>
                    <tr><td>Number of Observations Used:</td><td>${results.n_observations !== null ? results.n_observations : 'N/A'}</td></tr>
                    <tr><td>Used Regression Type:</td><td>${results.used_regression_type || 'N/A'}</td></tr>
                </tbody>
            </table>

            <h4 style="margin-top: 20px;">Critical Values</h4>
            <div class="commentary">
                <p>These critical values are benchmarks. If your Test Statistic is *smaller* (more negative) than a critical value, it means you can reject the null hypothesis at that specific significance level.</p>
            </div>
            <table>
                <thead>
                    <tr>
                        <th>Significance Level</th>
                        <th>Critical Value</th>
                    </tr>
                </thead>
                <tbody>
        `;

        if (criticalValues) {
            for (const [level, value] of Object.entries(criticalValues)) {
                html += `
                    <tr>
                        <td>${level}</td>
                        <td>${value !== null ? value.toFixed(4) : 'N/A'}</td>
                    </tr>
                `;
            }
        }

        html += `
                </tbody>
            </table>
            <div class="commentary">
                <p><strong>Overall Conclusion for '${results.series_name}':</strong> ${interpretation}</p>
                <p>If the series has a unit root (is non-stationary), it often needs to be differenced (e.g., using a 'd' order in ARIMA models) before applying many time series analyses to avoid spurious results.</p>
            </div>
        `;
        unitRootResultsArea.innerHTML = html;
    }

    /**
     * Toggles the visibility of UI elements based on the selected model.
     * @param {string} selectedModel - The currently selected model ('ols', 'arima', etc.).
     */
    function showModelUI(selectedModel) {
        const olsRegressionPanel = document.getElementById('olsRegressionUI');
        const arimaModelPanel = document.getElementById('arimaUI');

        if (olsRegressionPanel) {
            olsRegressionPanel.classList.toggle('hidden', selectedModel !== 'ols');
        }
        if (arimaModelPanel) {
            arimaModelPanel.classList.toggle('hidden', selectedModel !== 'arima');
        }
    }

    /**
     * Initializes the Unit Root Test widget.
     */
    function initializeUnitRootTestWidget() {
        console.log("Initializing Unit Root Test widget.");
        const unitRootResultsArea = document.getElementById('unitRootResultsArea');
        if (unitRootResultsArea) {
             unitRootResultsArea.innerHTML = '<p class="no-report">Select a time series and click "Run ADF Test".</p>';
        }

        const runAdfTestBtn = document.getElementById('runUnitRootTestBtn');
        if (runAdfTestBtn) {
            runAdfTestBtn.onclick = runAdfTest;
        }

        const unitRootSeriesSelect = document.getElementById('unitRootSeriesSelect');
         if (unitRootSeriesSelect) { // Always try to populate, even if dataId is null, to show '-- Select Series --'
            populateUnitRootSeriesSelector(currentDataId);
        }
    }

    /**
     * Populates the series selector for Unit Root Test.
     * @param {string} dataId - The ID of the current dataset.
     */
    async function populateUnitRootSeriesSelector(dataId) {
        const unitRootSeriesSelect = document.getElementById('unitRootSeriesSelect');
        if (!unitRootSeriesSelect) return;

        const currentSelectedValue = unitRootSeriesSelect.value; // Preserve selection
        unitRootSeriesSelect.innerHTML = '<option value="">-- Select Series --</option>';

        if (!dataId) {
            console.warn("populateUnitRootSeriesSelector called with no data ID. Cannot fetch columns.");
            return;
        }

        try {
            const response = await simulateBackendCall('/api/data/column-info', { data_id: dataId }, 'Fetch Column Info for Unit Root Test');
            const numericColumns = response.column_info.filter(col => col.dtype.includes('int') || col.dtype.includes('float'));
            numericColumns.forEach(col => {
                const option = document.createElement('option');
                option.value = col.name;
                option.textContent = `${col.name} (${col.dtype})`;
                unitRootSeriesSelect.appendChild(option);
            });
            if (currentSelectedValue && numericColumns.some(col => col.name === currentSelectedValue)) {
                unitRootSeriesSelect.value = currentSelectedValue;
            }
        } catch (error) {
            console.error("Error populating Unit Root series selector:", error);
        }
    }

    /**
     * Runs the ADF test.
     */
    async function runAdfTest() {
        if (!currentDataId) {
            alert('Please import data first to run ADF Test.');
            return;
        }

        const unitRootSeriesSelect = document.getElementById('unitRootSeriesSelect');
        const seriesName = unitRootSeriesSelect ? unitRootSeriesSelect.value : '';

        if (!seriesName) {
            alert('Please select a time series for the ADF Test.');
            return;
        }

        const unitRootResultsArea = document.getElementById('unitRootResultsArea');
        if (unitRootResultsArea) unitRootResultsArea.innerHTML = '<p>Running ADF Test... Please wait.</p>';

        const payload = {
            data_id: currentDataId,
            series_name: seriesName
        };

        try {
            const response = await simulateBackendCall('/api/statistics/unit-root-test', payload, 'Run ADF Test');
            displayUnitRootTestResults(response);
        } catch (error) {
            console.error('Error running ADF Test:', error);
            if (unitRootResultsArea) unitRootResultsArea.innerHTML = `<p style="color: #F44336;">Error running ADF Test: ${error.message}</p>`;
        }
    }


    // === PAGE INITIALIZATION FUNCTIONS (These are called by loadPage) ===
    // Define a map for page initialization functions
    const pageInitFunctions = {
        'data-workbench': initializeDataWorkbenchPage,
        'statistics': initializeStatisticsPage,
        'modeling-forecasting': initializeModelingForecastingPage,
        'key-analysis': initializeKeyAnalysisChart, // Assuming this initializes the chart for key analysis page
        'forecast-visualization': initializeForecastVisualizationChart, // Assuming this initializes the chart for forecast page
        'settings': initializeSettingsPage // Added for the Settings page
        // Add other page initialization functions here
    };


    /**
     * Initializes the Data Workbench page.
     */
    function initializeDataWorkbenchPage() {
        console.log("Data Workbench page initialized.");
        updateDataPreview([], [], "Upload data or import from API/SQL to see a preview.");
        populateColumnSelect([]);
        const dataCleaningReportContent = document.getElementById('dataCleaningReportContent');
        if (dataCleaningReportContent) {
            dataCleaningReportContent.innerHTML = '<p class="no-report">No cleaning report available yet. Upload data to begin.</p>';
        }
        hideCleaningActions();
        attachDynamicEventListeners(); // Re-attach listeners for inputs/buttons on this page
        initializeDataFilteringWidget(); // Initialize the data filtering widget

        // If data is already loaded, refresh the preview and cleaning report
        if (currentDataId) {
            simulateBackendCall('/api/data/preview', { data_id: currentDataId }, 'Get Data Preview')
                .then(response => {
                    updateDataPreview(response.data_preview, response.column_info, "Data preview refreshed.");
                    populateColumnSelect(response.column_info);
                    populateFilterDropdowns(response.column_info); // Also update filter dropdowns
                    return simulateBackendCall('/api/data/detect-issues', { data_id: currentDataId }, 'Refresh Cleaning Report');
                })
                .then(reportResponse => {
                    displayCleaningReport(reportResponse);
                })
                .catch(error => console.error("Error refreshing data workbench after load:", error));
        }
    }

    /**
     * Initializes the Statistics page.
     */
    function initializeStatisticsPage() {
        console.log("Statistics page initialized.");
        // Clear previous results or messages
        updateSummaryStatistics([]);
        updateCorrelationMatrix([]);

        const summaryStatsMessage = document.getElementById('summaryStatsMessage');
        const correlationMatrixMessage = document.getElementById('correlationMatrixMessage');
        const unitRootResultsArea = document.getElementById('unitRootResultsArea');

        // Set initial messages
        if (summaryStatsMessage) summaryStatsMessage.textContent = 'Loading summary statistics...';
        if (correlationMatrixMessage) correlationMatrixMessage.textContent = 'Loading correlation matrix...';
        if (unitRootResultsArea) unitRootResultsArea.innerHTML = '<p class="no-report">Select a time series and click "Run ADF Test".</p>';


        if (!currentDataId) {
            if (summaryStatsMessage) summaryStatsMessage.textContent = 'No data loaded. Please import data on the Data page.';
            if (correlationMatrixMessage) correlationMatrixMessage.textContent = 'No data loaded. Please import data on the Data page.';
            if (unitRootResultsArea) unitRootResultsArea.innerHTML = '<p class="no-report">No data loaded. Please import data on the Data page to run unit root tests.</p>';
            return;
        }

        // Fetch and display data for each widget on this page
        fetchSummaryStatistics(currentDataId);
        fetchCorrelationMatrix(currentDataId);
        initializeUnitRootTestWidget();
    }

    /**
     * Initializes the Modeling & Forecasting page.
     */
    function initializeModelingForecastingPage() {
        console.log("Modeling & Forecasting page initialized.");

        const modelSelect = document.getElementById('modelSelect');
        const runOlsRegressionBtn = document.getElementById('runOlsRegressionBtn');
        const runArimaModelBtn = document.getElementById('runArimaModelBtn');
        const olsResultsArea = document.getElementById('olsResultsArea');
        const arimaResultsArea = document.getElementById('arimaResultsArea');

        if (olsResultsArea) olsResultsArea.innerHTML = '<p class="no-report">Results will appear here after running the regression.</p>';
        if (arimaResultsArea) arimaResultsArea.innerHTML = '<p class="no-report">ARIMA Model results will appear here.</p>';

        if (modelSelect) {
            modelSelect.onchange = (event) => {
                const selectedModel = event.target.value;
                showModelUI(selectedModel);
                // Repopulate selectors for the newly selected model only if data is available
                if (currentDataId) {
                    if (selectedModel === 'ols') {
                        populateModelingVariableSelectors(currentDataId);
                    } else if (selectedModel === 'arima') {
                        populateArimaSeriesSelector(currentDataId);
                    }
                }
            };
        }

        // Set initial model based on current selection or default
        const initialModel = modelSelect ? modelSelect.value : 'ols';
        showModelUI(initialModel); // Show UI for the default selected model

        // Populate selectors for the initial model or show no data message
        if (currentDataId) {
            if (initialModel === 'ols') {
                populateModelingVariableSelectors(currentDataId);
            } else if (initialModel === 'arima') {
                populateArimaSeriesSelector(currentDataId);
            }
        } else {
            // If no data, display message in both OLS and ARIMA areas
            if (olsResultsArea) olsResultsArea.innerHTML = '<p class="no-report">Please import data on the Data page to run models.</p>';
            if (arimaResultsArea) arimaResultsArea.innerHTML = '<p class="no-report">Please import data on the Data page to run models.</p>';
        }

        if (runOlsRegressionBtn) {
            runOlsRegressionBtn.onclick = runOlsRegression;
        }

        if (runArimaModelBtn) {
            runArimaModelBtn.onclick = runArimaModel;
        }
    }


    /**
     * Initializes the Key Analysis chart.
     */
    function initializeKeyAnalysisChart() {
        const keyAnalysisCtx = document.getElementById('keyAnalysisChart');
        if (!keyAnalysisCtx) return;

        if (chartInstances['keyAnalysisChart']) chartInstances['keyAnalysisChart'].destroy();
        chartInstances['keyAnalysisChart'] = new Chart(keyAnalysisCtx.getContext('2d'), {
            type: 'line',
            data: {
                labels: ['COP', 'Fedon', 'Redon', 'fastaenprachtere', 'SO One', 'UTM'],
                datasets: [
                    {
                        label: 'Dataset 1',
                        data: [12, 19, 3, 5, 2, 3], // Example data
                        borderColor: '#4CAF50',
                        backgroundColor: 'rgba(76, 175, 80, 0.2)',
                        fill: false,
                        tension: 0.3
                    },
                    {
                        label: 'Dataset 2',
                        data: [5, 10, 8, 15, 7, 11], // Example data
                        borderColor: '#2196F3',
                        backgroundColor: 'rgba(33, 150, 243, 0.2)',
                        fill: false,
                        tension: 0.3
                    },
                    {
                        label: 'Dataset 3',
                        data: [8, 14, 6, 10, 12, 9], // Example data
                        borderColor: '#FFC107',
                        backgroundColor: 'rgba(255, 193, 7, 0.2)',
                        fill: false,
                        tension: 0.3
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        labels: {
                            color: '#c0c0c0'
                        }
                    },
                    tooltip: {
                        backgroundColor: '#333',
                        titleColor: '#fff',
                        bodyColor: '#fff'
                    }
                },
                scales: {
                    x: {
                        grid: {
                            color: 'rgba(15, 52, 96, 0.5)'
                        },
                        ticks: {
                            color: '#a0a0a0'
                        }
                    },
                    y: {
                        grid: {
                            color: 'rgba(15, 52, 96, 0.5)'
                        },
                        ticks: {
                            color: '#a0a0a0'
                        }
                    }
                }
            }
        });
        // Dummy function to fetch data for the chart, replace with actual API call
        // fetchDataForKeyAnalysisChart();
    }

    /**
     * Initializes the Forecast Visualization chart.
     */
    function initializeForecastVisualizationChart() {
        const forecastCtx = document.getElementById('forecastChart');
        if (!forecastCtx) return;

        if (chartInstances['forecastChart']) chartInstances['forecastChart'].destroy();
        chartInstances['forecastChart'] = new Chart(forecastCtx.getContext('2d'), {
            type: 'line',
            data: {
                labels: ['2023-01', '2023-02', '2023-03', '2023-04', '2023-05', '2023-06', '2023-07', '2023-08', '2023-09', '2023-10', '2023-11', '2023-12', '2024-01', '2024-02', '2024-03'], // Example labels
                datasets: [
                    {
                        label: 'Historical Data',
                        data: [100, 110, 105, 120, 115, 130, 125, 140, 135, 150, 145, 160], // Example historical data
                        borderColor: '#4CAF50',
                        backgroundColor: 'rgba(76, 175, 80, 0.1)',
                        fill: true,
                        tension: 0.4
                    },
                    {
                        label: 'Predicted Data',
                        data: [null, null, null, null, null, null, null, null, null, null, null, 160, 165, 170, 175], // Example predicted data (starts after historical)
                        borderColor: '#2196F3',
                        backgroundColor: 'rgba(33, 150, 243, 0.3)',
                        fill: true,
                        tension: 0.4
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        labels: {
                            color: '#c0c0c0'
                        }
                    },
                    tooltip: {
                        backgroundColor: '#333',
                        titleColor: '#fff',
                        bodyColor: '#fff'
                    }
                },
                scales: {
                    x: {
                        grid: {
                            color: 'rgba(15, 52, 96, 0.5)'
                        },
                        ticks: {
                            color: '#a0a0a0'
                        }
                    },
                    y: {
                        grid: {
                            color: 'rgba(15, 52, 96, 0.5)'
                        },
                        ticks: {
                            color: '#a0a0a0'
                        }
                    }
                }
            }
        });
        // Dummy function to fetch data for the chart, replace with actual API call
        // fetchDataForForecastVisualizationChart();
    }


    /**
     * Initializes the Data Filtering & Selection widget.
     */
    function initializeDataFilteringWidget() {
        console.log("Initializing Data Filtering Widget.");

        const addFilterConditionBtn = document.getElementById('addFilterConditionBtn');
        const applyFilterSelectionBtn = document.getElementById('applyFilterSelectionBtn');
        const clearFilterSelectionBtn = document.getElementById('clearFilterSelectionBtn');
        const filterConditionsContainer = document.getElementById('filterConditionsContainer');
        const columnsToSelect = document.getElementById('columnsToSelect');

        if (addFilterConditionBtn) {
            addFilterConditionBtn.onclick = addFilterConditionRow;
        }
        if (applyFilterSelectionBtn) {
            applyFilterSelectionBtn.onclick = applyFilterSelection;
        }
        if (clearFilterSelectionBtn) {
            clearFilterSelectionBtn.onclick = clearAllFilters;
        }

        // Add a default filter row if none exist on page load
        if (filterConditionsContainer && filterConditionsContainer.children.length === 0) {
            addFilterConditionRow();
        }

        // Event delegation for operator change on dynamically added rows
        if(filterConditionsContainer) {
            filterConditionsContainer.addEventListener('change', function(event) {
                if (event.target && event.target.classList.contains('filter-operator-select')) {
                    handleOperatorChange(event);
                }
            });
        }

        // Populate dropdowns initially if data is already loaded
        if (currentDataId) {
            simulateBackendCall('/api/data/column-info', { data_id: currentDataId }, 'Fetch Column Info for Filters')
                .then(response => {
                    populateFilterDropdowns(response.column_info);
                })
                .catch(error => {
                    console.error("Error fetching column info for filter widget:", error);
                    const filterResultsReport = document.getElementById('filterResultsReport');
                    if (filterResultsReport) {
                        filterResultsReport.innerHTML = `<p style="color: #F44336;">Error loading columns for filters: ${error.message}</p>`;
                    }
                });
        } else {
            populateFilterDropdowns([]); // Populate with empty options if no data
        }
    }

    /**
     * Populates the filter dropdowns and column selection list with available column names.
     * @param {Array<object>} columnInfo - Array of column objects (name, dtype).
     */
    function populateFilterDropdowns(columnInfo) {
        const columnsToSelect = document.getElementById('columnsToSelect');
        const filterColumnSelects = document.querySelectorAll('.filter-column-select');

        if (!columnsToSelect && filterColumnSelects.length === 0) return;

        // Populate the multi-select for column selection
        if (columnsToSelect) {
            const currentSelectedValues = Array.from(columnsToSelect.options)
                                                .filter(option => option.selected)
                                                .map(option => option.value);
            columnsToSelect.innerHTML = '';
            columnInfo.forEach(col => {
                const option = document.createElement('option');
                option.value = col.name;
                option.textContent = `${col.name} (${col.dtype})`;
                columnsToSelect.appendChild(option);
            });
            // Restore previously selected values
            Array.from(columnsToSelect.options).forEach(option => {
                if (currentSelectedValues.includes(option.value)) {
                    option.selected = true;
                }
            });
        }

        // Populate individual filter condition dropdowns
        filterColumnSelects.forEach(select => {
            const selectedValue = select.value; // Preserve selected value if it exists
            select.innerHTML = '<option value="">-- Select Column --</option>';
            columnInfo.forEach(col => {
                const option = document.createElement('option');
                option.value = col.name;
                option.textContent = `${col.name} (${col.dtype})`;
                select.appendChild(option);
            });
            if (selectedValue && columnInfo.some(col => col.name === selectedValue)) {
                select.value = selectedValue;
            }
        });
    }

    /**
     * Adds a new filter condition row to the UI.
     */
    function addFilterConditionRow() {
        const filterConditionsContainer = document.getElementById('filterConditionsContainer');
        if (!filterConditionsContainer) return;

        filterCounter++;
        const newRow = document.createElement('div');
        newRow.classList.add('filter-condition-row');
        newRow.dataset.filterId = filterCounter;

        newRow.innerHTML = `
            <select class="filter-column-select" title="Select Column for Filter">
                <option value="">-- Select Column --</option>
            </select>
            <select class="filter-operator-select" title="Select Operator">
                <option value="=">=</option>
                <option value="!=">!=</option>
                <option value=">">></option>
                <option value="<"><</option>
                <option value=">=">>=</option>
                <option value="<="><=</option>
                <option value="contains">Contains</option>
                <option value="starts_with">Starts With</option>
                <option value="ends_with">Ends With</option>
                <option value="is_null">Is Null</option>
                <option value="is_not_null">Is Not Null</option>
            </select>
            <input
                type="text"
                class="filter-value-input"
                placeholder="Value (e.g., 100, text)"
                title="Enter filter value"
            />
            <button class="remove-filter-btn" title="Remove this filter condition">
                <i class="fas fa-times"></i>
            </button>
        `;

        // Attach event listeners directly to the new elements
        newRow.querySelector('.remove-filter-btn').addEventListener('click', removeFilterConditionRow);
        newRow.querySelector('.filter-operator-select').addEventListener('change', handleOperatorChange);

        filterConditionsContainer.appendChild(newRow);

        // Populate new row's column select if data is available
        if (currentDataId) {
            simulateBackendCall('/api/data/column-info', { data_id: currentDataId }, 'Fetch Column Info for New Filter Row')
                .then(response => {
                    const newColumnSelect = newRow.querySelector('.filter-column-select');
                    newColumnSelect.innerHTML = '<option value="">-- Select Column --</option>';
                    response.column_info.forEach(col => {
                        const option = document.createElement('option');
                        option.value = col.name;
                        option.textContent = `${col.name} (${col.dtype})`;
                        newColumnSelect.appendChild(option);
                    });
                })
                .catch(error => console.error("Error populating new filter row columns:", error));
        } else {
            const newColumnSelect = newRow.querySelector('.filter-column-select');
            newColumnSelect.innerHTML = '<option value="">-- Select Column --</option>'; // Clear if no data
        }
    }

    /**
     * Removes a filter condition row from the UI.
     * @param {Event} event - The click event.
     */
    function removeFilterConditionRow(event) {
        const filterConditionsContainer = document.getElementById('filterConditionsContainer');
        const rowToRemove = event.target.closest('.filter-condition-row');
        if (rowToRemove && filterConditionsContainer) {
            filterConditionsContainer.removeChild(rowToRemove);
        }
        // Always ensure at least one empty filter row is present
        if (filterConditionsContainer && filterConditionsContainer.children.length === 0) {
            addFilterConditionRow();
        }
    }

    /**
     * Handles changes in the filter operator, enabling/disabling the value input as needed.
     * @param {Event} event - The change event.
     */
    function handleOperatorChange(event) {
        const operatorSelect = event.target;
        const filterValueInput = operatorSelect.closest('.filter-condition-row').querySelector('.filter-value-input');
        const selectedOperator = operatorSelect.value;

        if (selectedOperator === 'is_null' || selectedOperator === 'is_not_null') {
            filterValueInput.value = '';
            filterValueInput.disabled = true;
            filterValueInput.placeholder = 'N/A';
        } else {
            filterValueInput.disabled = false;
            filterValueInput.placeholder = 'Value (e.g., 100, text)';
        }
    }

    /**
     * Applies the selected filters and column selection to the dataset.
     */
    async function applyFilterSelection() {
        if (!currentDataId) {
            alert('Please import data first to apply filters.');
            return;
        }

        const columnsToSelectElement = document.getElementById('columnsToSelect');
        const filterConditionsContainer = document.getElementById('filterConditionsContainer');
        const filterResultsReport = document.getElementById('filterResultsReport');

        if(filterResultsReport) filterResultsReport.innerHTML = '<p class="no-report">Applying filters and selection...</p>';

        const allColumnOptions = Array.from(columnsToSelectElement.options);
        const selectedColumnsByUser = allColumnOptions.filter(option => option.selected).map(option => option.value);

        let finalSelectedColumnsToBackend = null;

        // Only send selected_columns if some columns are explicitly selected AND it's not all columns (which means no change)
        if (allColumnOptions.length > 0 && selectedColumnsByUser.length > 0 && selectedColumnsByUser.length < allColumnOptions.length) {
            finalSelectedColumnsToBackend = selectedColumnsByUser;
        } else if (selectedColumnsByUser.length === allColumnOptions.length) {
            // If all are selected, it's equivalent to selecting none (keeping all original columns)
            finalSelectedColumnsToBackend = null;
        }


        const filters = [];
        let hasError = false;

        filterConditionsContainer.querySelectorAll('.filter-condition-row').forEach(row => {
            if (hasError) return; // Stop processing if an error has already occurred

            const columnSelect = row.querySelector('.filter-column-select');
            const operatorSelect = row.querySelector('.filter-operator-select');
            const valueInput = row.querySelector('.filter-value-input');

            const column = columnSelect.value;
            const operator = operatorSelect.value;
            let value = valueInput.value.trim();

            // Skip genuinely empty rows (no column, no operator, no value)
            if (!column && !operator && !value) {
                return;
            }

            // Validation for column selection
            if (!column && !(operator === 'is_null' || operator === 'is_not_null')) {
                if(filterResultsReport) filterResultsReport.innerHTML = `<p style="color: #F44336;">Error: Filter condition requires a selected column.</p>`;
                hasError = true;
                return;
            }

            // Validation for value input based on operator
            if (operator === 'is_null' || operator === 'is_not_null') {
                value = null; // Value is explicitly null for these operators
            } else if (value === '') {
                if(filterResultsReport) filterResultsReport.innerHTML = `<p style="color: #F44336;">Error: Filter value cannot be empty for operator '${operator}' on column '${column}'.</p>`;
                hasError = true;
                return;
            } else {
                // Attempt to convert value to number if possible for backend, handle boolean strings
                let processedValueForNumber = value.replace(/,/g, '.');
                if (!isNaN(processedValueForNumber) && processedValueForNumber !== '') {
                    value = parseFloat(processedValueForNumber);
                } else if (value.toLowerCase() === 'true') {
                    value = true;
                } else if (value.toLowerCase() === 'false') {
                    value = false;
                }
            }

            filters.push({
                column: column,
                operator: operator,
                value: value
            });
        });

        if (hasError) {
            return;
        }

        const payload = {
            data_id: currentDataId,
            filters: filters,
            selected_columns: finalSelectedColumnsToBackend
        };

        try {
            const response = await simulateBackendCall('/api/data/filter', payload, 'Apply Filters & Selection');
            console.log('Filter applied:', response);
            if(filterResultsReport) {
                filterResultsReport.innerHTML = '<p><strong>Filter Results:</strong></p>';
                if (response.report_messages && response.report_messages.length > 0) {
                    filterResultsReport.innerHTML += '<ul>' + response.report_messages.map(msg => `<li>${msg}</li>`).join('') + '</ul>';
                } else if (response.message) {
                    filterResultsReport.innerHTML += `<p>${response.message}</p>`;
                } else {
                    filterResultsReport.innerHTML += `<p>Filters applied successfully.</p>`;
                }
            }

            // Update all related UI components
            updateDataPreview(response.data_preview, response.column_info, response.message);
            populateFilterDropdowns(response.column_info);
            populateColumnSelect(response.column_info);
            fetchSummaryStatistics(currentDataId); // Refresh stats based on filtered data
        } catch (error) {
            console.error('Error applying filters:', error);
            if(filterResultsReport) filterResultsReport.innerHTML = `<p style="color: #F44336;">Error applying filters: ${error.message}</p>`;
        }
    }

    /**
     * Clears all filters and reloads the original data preview.
     */
    async function clearAllFilters() {
        if (!currentDataId) {
            alert('No data loaded to clear filters for.');
            return;
        }

        const columnsToSelectElement = document.getElementById('columnsToSelect');
        const filterConditionsContainer = document.getElementById('filterConditionsContainer');
        const filterResultsReport = document.getElementById('filterResultsReport');

        if (columnsToSelectElement) {
            Array.from(columnsToSelectElement.options).forEach(option => option.selected = false); // Deselect all
        }
        if (filterConditionsContainer) {
            filterConditionsContainer.innerHTML = ''; // Clear all filter rows
            addFilterConditionRow(); // Add back one default empty row
        }
        if (filterResultsReport) {
            filterResultsReport.innerHTML = '<p class="no-report">Filters cleared. Reloading original data...</p>';
        }

        try {
            // Re-request the original data preview to "undo" filtering
            const response = await simulateBackendCall('/api/data/preview', { data_id: currentDataId, reset_filters: true }, 'Clear Filters & Reload Original Data');
            console.log('Original data reloaded:', response);
            if(filterResultsReport) filterResultsReport.innerHTML = '<p>All filters cleared. Showing original data.</p>';

            updateDataPreview(response.data_preview, response.column_info, "Showing original data preview.");
            populateFilterDropdowns(response.column_info);
            populateColumnSelect(response.column_info);
            fetchSummaryStatistics(currentDataId); // Refresh stats based on original data
        } catch (error) {
            console.error('Error clearing filters:', error);
            if(filterResultsReport) filterResultsReport.innerHTML = `<p style="color: #F44336;">Error clearing filters: ${error.message}</p>`;
        }
    }

    /**
     * Populates OLS dependent/independent variable selectors.
     * @param {string} dataId - The ID of the current dataset.
     */
    async function populateModelingVariableSelectors(dataId) {
        console.log("Populating OLS variable selectors...");
        const dependentVariableSelect = document.getElementById('dependentVariableSelect');
        const independentVariablesSelect = document.getElementById('independentVariablesSelect');
        const olsResultsArea = document.getElementById('olsResultsArea');

        if (!dependentVariableSelect || !independentVariablesSelect || !olsResultsArea) return;

        const currentDependentVar = dependentVariableSelect.value;
        const currentIndependentVars = Array.from(independentVariablesSelect.options)
                                            .filter(option => option.selected)
                                            .map(option => option.value);

        dependentVariableSelect.innerHTML = '<option value="">-- Select Y --</option>';
        independentVariablesSelect.innerHTML = '';
        olsResultsArea.innerHTML = '<p class="no-report">Loading variables...</p>';

        if (!dataId) {
            olsResultsArea.innerHTML = '<p class="no-report">No data loaded. Please import data on the Data page.</p>';
            return;
        }

        try {
            const response = await simulateBackendCall('/api/data/column-info', { data_id: dataId }, 'Fetch Column Info for OLS Modeling');
            const numericColumns = response.column_info.filter(col => col.dtype.includes('int') || col.dtype.includes('float'));

            if (numericColumns.length === 0) {
                olsResultsArea.innerHTML = '<p class="no-report">No numeric columns available for regression.</p>';
                return;
            }

            numericColumns.forEach(col => {
                const optionY = document.createElement('option');
                optionY.value = col.name;
                optionY.textContent = `${col.name} (${col.dtype})`;
                dependentVariableSelect.appendChild(optionY);

                const optionX = document.createElement('option');
                optionX.value = col.name;
                optionX.textContent = `${col.name} (${col.dtype})`;
                independentVariablesSelect.appendChild(optionX);
            });

            // Restore previous selections
            if (currentDependentVar && numericColumns.some(col => col.name === currentDependentVar)) {
                dependentVariableSelect.value = currentDependentVar;
            }
            Array.from(independentVariablesSelect.options).forEach(option => {
                if (currentIndependentVars.includes(option.value)) {
                    option.selected = true;
                }
            });

            olsResultsArea.innerHTML = '<p class="no-report">Select variables and click "Run OLS Regression".</p>';

        } catch (error) {
            console.error("Error populating OLS variable selectors:", error);
            olsResultsArea.innerHTML = `<p class="no-report" style="color: #F44336;">Error loading columns: ${error.message}</p>`;
        }
    }

    /**
     * Runs OLS Regression by sending data to the backend.
     */
    async function runOlsRegression() {
        if (!currentDataId) {
            alert('Please import data first to run OLS Regression.');
            return;
        }

        const dependentVariableSelect = document.getElementById('dependentVariableSelect');
        const independentVariablesSelect = document.getElementById('independentVariablesSelect');
        const olsResultsArea = document.getElementById('olsResultsArea');

        const dependentVar = dependentVariableSelect ? dependentVariableSelect.value : '';
        const independentVars = Array.from(independentVariablesSelect.options)
                                .filter(option => option.selected)
                                .map(option => option.value);

        if (!dependentVar) {
            alert('Please select a dependent variable (Y).');
            return;
        }
        if (independentVars.length === 0) {
            alert('Please select at least one independent variable (X).');
            return;
        }
        if (independentVars.includes(dependentVar)) {
            alert('Dependent variable cannot also be an independent variable.');
            return;
        }

        olsResultsArea.innerHTML = '<p>Running OLS Regression... Please wait.</p>';

        const payload = {
            data_id: currentDataId,
            dependent_var: dependentVar,
            independent_vars: independentVars
        };

        try {
            const response = await simulateBackendCall('/api/model/ols', payload, 'Run OLS Regression');
            console.log('OLS Regression results from backend:', response);
            displayOlsResults(response);
        } catch (error) {
            console.error('Error running OLS Regression:', error);
            olsResultsArea.innerHTML = `<p style="color: #F44336;">Error running OLS Regression: ${error.message}</p>`;
        }
    }

    /**
     * Populates ARIMA series selector.
     * @param {string} dataId - The ID of the current dataset.
     */
    async function populateArimaSeriesSelector(dataId) {
        console.log("Populating ARIMA series selector...");
        const arimaSeriesSelect = document.getElementById('arimaSeriesSelect');
        const arimaResultsArea = document.getElementById('arimaResultsArea');

        if (!arimaSeriesSelect || !arimaResultsArea) return;

        const currentSelectedSeries = arimaSeriesSelect.value;
        arimaSeriesSelect.innerHTML = '<option value="">-- Select Series --</option>';
        arimaResultsArea.innerHTML = '<p class="no-report">Loading available time series...</p>';

        if (!dataId) {
            arimaResultsArea.innerHTML = '<p class="no-report">No data loaded. Please import data on the Data page.</p>';
            return;
        }

        try {
            const response = await simulateBackendCall('/api/data/column-info', { data_id: dataId }, 'Fetch Column Info for ARIMA Modeling');
            const numericColumns = response.column_info.filter(col => col.dtype.includes('int') || col.dtype.includes('float'));

            if (numericColumns.length === 0) {
                arimaResultsArea.innerHTML = '<p class="no-report">No numeric columns available for ARIMA modeling.</p>';
                return;
            }

            numericColumns.forEach(col => {
                const option = document.createElement('option');
                option.value = col.name;
                option.textContent = `${col.name} (${col.dtype})`;
                arimaSeriesSelect.appendChild(option);
            });

            // Restore previous selection
            if (currentSelectedSeries && numericColumns.some(col => col.name === currentSelectedSeries)) {
                arimaSeriesSelect.value = currentSelectedSeries;
            }

            arimaResultsArea.innerHTML = '<p class="no-report">Select a time series and ARIMA orders (p, d, q) then click "Run ARIMA Model".</p>';

        } catch (error) {
            console.error("Error populating ARIMA series selector:", error);
            arimaResultsArea.innerHTML = `<p style="color: #F44336;">Error loading columns: ${error.message}</p>`;
        }
    }

    /**
     * Runs ARIMA Model by sending data to the backend.
     */
    async function runArimaModel() {
        if (!currentDataId) {
            alert('Please import data first to run ARIMA Model.');
            return;
        }

        const arimaSeriesSelect = document.getElementById('arimaSeriesSelect');
        const arimaP = document.getElementById('arimaP');
        const arimaD = document.getElementById('arimaD');
        const arimaQ = document.getElementById('arimaQ');
        const arimaResultsArea = document.getElementById('arimaResultsArea');

        const seriesName = arimaSeriesSelect ? arimaSeriesSelect.value : '';
        const p = parseInt(arimaP ? arimaP.value : '0');
        const d = parseInt(arimaD ? arimaD.value : '0');
        const q = parseInt(arimaQ ? arimaQ.value : '0');

        if (!seriesName) {
            alert('Please select a time series for ARIMA modeling.');
            return;
        }
        if (isNaN(p) || p < 0 || isNaN(d) || d < 0 || isNaN(q) || q < 0) {
            alert('ARIMA orders (p, d, q) must be non-negative integers.');
            return;
        }

        arimaResultsArea.innerHTML = '<p>Running ARIMA Model... Please wait.</p>';

        const payload = {
            data_id: currentDataId,
            series_name: seriesName,
            p: p,
            d: d,
            q: q
        };

        try {
            const response = await simulateBackendCall('/api/model/arima', payload, 'Run ARIMA Model');
            console.log('ARIMA Model results from backend:', response);
            displayArimaResults(response);
        } catch (error) {
            console.error('Error running ARIMA Model:', error);
            arimaResultsArea.innerHTML = `<p style="color: #F44336;">Error running ARIMA Model: ${error.message}</p>`;
        }
    }

    /**
     * Initializes the Settings page and attaches event listeners for its controls.
     */
    function initializeSettingsPage() {
        console.log("Settings page initialized.");
        const toggleCommentarySwitch = document.getElementById('toggleCommentarySwitch');
        if (toggleCommentarySwitch) {
            // Set initial state from localStorage
            const hidePreference = localStorage.getItem('hideComments');
            toggleCommentarySwitch.checked = (hidePreference === 'true');

            toggleCommentarySwitch.addEventListener('change', function() {
                setCommentVisibility(this.checked);
            });
        }
    }


    // Event listener for sidebar navigation
    sidebarNavItems.forEach(item => {
        item.addEventListener('click', function(event) {
            event.preventDefault(); // Prevent default link behavior
            const pageName = this.dataset.page;
            // Remove 'active' class from all, add to clicked
            sidebarNavItems.forEach(navItem => navItem.classList.remove('active'));
            this.classList.add('active');
            loadPage(pageName);
        });
    });

    // Initial page load
    // Determine which page to load initially based on URL or default
    const initialPageName = window.location.pathname.startsWith('/pages/')
        ? window.location.pathname.replace('/pages/', '').replace('.html', '')
        : 'data-workbench'; // Default to data-workbench for /index.html

    // Set active class for the initial page in sidebar
    const initialSidebarItem = document.querySelector(`.sidebar-nav li[data-page="${initialPageName}"]`);
    if (initialSidebarItem) {
        initialSidebarItem.classList.add('active');
    }

    loadPage(initialPageName);
});