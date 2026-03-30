// ========== popup.js ==========
// Popup UI controller for the STST Attendance Exporter

let selectedFormat = 'csv';

// ---- DOM refs ----
const logArea = document.getElementById('logArea');
const btnStart = document.getElementById('btnStart');
const btnStop = document.getElementById('btnStop');
const btnExport = document.getElementById('btnExport');
const progressCard = document.getElementById('progressCard');
const progressFill = document.getElementById('progressFill');
const progressLabel = document.getElementById('progressLabel');
const progressPercent = document.getElementById('progressPercent');
const jobCountEl = document.getElementById('jobCount');
const recordCountEl = document.getElementById('recordCount');
const exportSection = document.getElementById('exportSection');
const warning = document.getElementById('warning');

// ---- Logging ----
function addLog(msg, level = 'info') {
  const div = document.createElement('div');
  div.className = `log-${level}`;
  div.textContent = `[${new Date().toLocaleTimeString('ja-JP')}] ${msg}`;
  logArea.appendChild(div);
  logArea.scrollTop = logArea.scrollHeight;
}

// ---- Format selector ----
document.querySelectorAll('.format-option').forEach(el => {
  el.addEventListener('click', () => {
    document.querySelectorAll('.format-option').forEach(o => o.classList.remove('active'));
    el.classList.add('active');
    selectedFormat = el.dataset.format;
  });
});

// ---- State management ----
function updateUI(state) {
  if (!state) return;

  const { status, totalJobs, completedJobs, totalRecords, currentJob, logs } = state;

  jobCountEl.textContent = completedJobs || '--';
  recordCountEl.textContent = totalRecords || '--';

  if (status === 'idle') {
    btnStart.style.display = 'block';
    btnStop.style.display = 'none';
    progressCard.style.display = 'none';
    if (totalRecords > 0) {
      exportSection.style.display = 'block';
    }
  } else if (status === 'running') {
    btnStart.style.display = 'none';
    btnStop.style.display = 'block';
    progressCard.style.display = 'block';
    exportSection.style.display = 'none';

    const pct = totalJobs > 0 ? Math.round((completedJobs / totalJobs) * 100) : 0;
    progressFill.style.width = pct + '%';
    progressPercent.textContent = pct + '%';
    progressLabel.textContent = currentJob || '処理中...';
  } else if (status === 'done') {
    btnStart.style.display = 'block';
    btnStart.textContent = '再スクレイピング';
    btnStop.style.display = 'none';
    progressCard.style.display = 'block';
    exportSection.style.display = 'block';

    progressFill.style.width = '100%';
    progressPercent.textContent = '100%';
    progressLabel.textContent = '完了!';
  } else if (status === 'error' || status === 'stopped') {
    btnStart.style.display = 'block';
    btnStart.textContent = 'スクレイピング再開';
    btnStop.style.display = 'none';
    if (totalRecords > 0) {
      exportSection.style.display = 'block';
    }
  }
}

// ---- Init: load persisted state ----
async function init() {
  const stored = await browser.storage.local.get(['scrapeState', 'scrapeLogs', 'attendanceData']);

  if (stored.scrapeState) {
    updateUI(stored.scrapeState);
  }

  if (stored.scrapeLogs && stored.scrapeLogs.length > 0) {
    logArea.innerHTML = '';
    stored.scrapeLogs.slice(-50).forEach(l => {
      const div = document.createElement('div');
      div.className = `log-${l.level}`;
      div.textContent = `[${l.time}] ${l.msg}`;
      logArea.appendChild(div);
    });
    logArea.scrollTop = logArea.scrollHeight;
  }

  // Render contributions graph if data exists
  if (stored.attendanceData) {
    renderContributionsGraph(stored.attendanceData);
  }

  // Check if we're on the correct page
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url || !tab.url.includes('asrv.sic.shibaura-it.ac.jp/STST')) {
    warning.style.display = 'block';
    btnStart.disabled = true;
  }
}

// ---- Start scraping ----
btnStart.addEventListener('click', async () => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    addLog("error: failed to get tabs.")
    return;
  };

  // Clear previous data
  await browser.storage.local.set({
    scrapeState: {
      status: 'running',
      totalJobs: 0,
      completedJobs: 0,
      totalRecords: 0,
      currentJob: '初期化中...'
    },
    scrapeLogs: [],
    attendanceData: [],
    scrapeControl: { action: 'start' }
  });

  logArea.innerHTML = '';
  addLog('スクレイピングを開始します...', 'info');

  // Navigate to Proj page, or reload if already there
  // This ensures the content script loads fresh and picks up the 'start' control
  if (!tab.url.includes('/STST/ja/Menu/Proj')) {
    await browser.tabs.update(tab.id, { url: 'https://asrv.sic.shibaura-it.ac.jp/STST/ja/Menu/Proj' });
    addLog('アルバイト一覧ページに移動中...', 'info');
  } else {
    // Try sending message; if content script isn't loaded, reload the page
    try {
      await browser.tabs.sendMessage(tab.id, { type: 'START_SCRAPE' });
    } catch (e) {
      addLog('コンテンツスクリプト未検出 - ページをリロード', 'info');
      await browser.tabs.reload(tab.id);
    }
  }

  updateUI({
    status: 'running', totalJobs: 0, completedJobs: 0, totalRecords: 0, currentJob: '初期化中...'
  });
});

// ---- Stop scraping ---- FORCE KILL via tab reload ----
btnStop.addEventListener('click', async () => {
  // 1) Set stop flag + stopped state immediately
  await browser.storage.local.set({
    scrapeControl: { action: 'stop' },
    scrapeState: {
      ...(await browser.storage.local.get('scrapeState')).scrapeState,
      status: 'stopped'
    }
  });

  // 2) Force-reload the tab to kill all running content scripts
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url && tab.url.includes('asrv.sic.shibaura-it.ac.jp')) {
    await browser.tabs.update(tab.id, { url: 'https://asrv.sic.shibaura-it.ac.jp/STST/ja/Menu/Proj' });
  }

  addLog('強制中止しました', 'warn');
  updateUI({ ...(await browser.storage.local.get('scrapeState')).scrapeState });
});

// ---- Export ----
btnExport.addEventListener('click', async () => {
  const { attendanceData } = await browser.storage.local.get('attendanceData');
  if (!attendanceData || attendanceData.length === 0) {
    addLog('エクスポートするデータがありません', 'error');
    return;
  }

  if (selectedFormat === 'csv') {
    exportCSV(attendanceData);
  } else if (selectedFormat === 'json') {
    exportJSON(attendanceData);
  } else if (selectedFormat === 'xlsx') {
    exportCSV(attendanceData); // fallback to CSV, note in log
    addLog('XLSX形式はCSVとしてエクスポートされます（Excelで開けます）', 'warn');
  }
});

function exportCSV(data) {
  let csv = '\uFEFF' + 'アルバイト名,管理番号,日付,曜日,出勤,退勤,休憩,勤務内容,承認\n';
  data.forEach(job => {
    const match = job.jobTitle.match(/\((\d+)\)/);
    const id = match ? match[1] : '';
    const name = job.jobTitle.replace(/ \(\d+\)$/, '');
    if (job.records.length === 0) {
      csv += `"${name}",${id},,,,,,,"レコードなし"\n`;
    } else {
      job.records.forEach(r => {
        const content = (r.勤務内容 || '').replace(/"/g, '""');
        csv += `"${name}",${id},${r.日付},${r.曜日},${r.出勤},${r.退勤},${r.休憩},"${content}",${r.承認}\n`;
      });
    }
  });

  downloadFile(csv, 'attendance_data.csv', 'text/csv;charset=utf-8');
  addLog('CSVファイルをエクスポートしました', 'success');
}

function exportJSON(data) {
  const json = JSON.stringify(data, null, 2);
  downloadFile(json, 'attendance_data.json', 'application/json');
  addLog('JSONファイルをエクスポートしました', 'success');
}

function downloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);

  browser.tabs.create({url: url});
  // if (browser.downloads && browser.downloads.download) {
  //   browser.downloads.download({
  //     url: url,
  //     filename: filename,
  //     saveAs: true
  //   }).catch(() => {
  //     fallbackDownload(url, filename);
  //   });
  // } else {
  //   fallbackDownload(url, filename);
  // }
}

function fallbackDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// ---- Listen for state updates ----
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;

  if (changes.scrapeState) {
    updateUI(changes.scrapeState.newValue);
  }

  if (changes.scrapeLogs) {
    const logs = changes.scrapeLogs.newValue || [];
    if (logs.length > 0) {
      const last = logs[logs.length - 1];
      addLog(last.msg, last.level);
    }
  }

  if (changes.attendanceData) {
    renderContributionsGraph(changes.attendanceData.newValue);
  }
});

// ---- Contributions Graph ----
function parseTimeToHours(timeStr) {
  if (!timeStr || timeStr === '-') return 0;
  const match = timeStr.match(/(\d+):(\d+)/);
  if (!match) return 0;
  return parseInt(match[1]) + parseInt(match[2]) / 60;
}

function calculateDailyHours(attendanceData) {
  const dailyHours = {};
  
  if (!attendanceData || attendanceData.length === 0) return dailyHours;
  
  attendanceData.forEach(job => {
    if (!job.records) return;
    
    job.records.forEach(record => {
      const date = record.日付; // format: YYYY/MM/DD
      if (!date) return;
      
      const start = parseTimeToHours(record.出勤);
      const end = parseTimeToHours(record.退勤);
      const breakTime = parseTimeToHours(record.休憩);
      
      if (start > 0 && end > 0) {
        let hours = end - start - breakTime;
        if (hours < 0) hours += 24; // Handle overnight shifts
        
        dailyHours[date] = (dailyHours[date] || 0) + hours;
      }
    });
  });
  
  return dailyHours;
}

function getLevel(hours) {
  if (hours === 0) return 0;
  if (hours < 3) return 1;
  if (hours < 6) return 2;
  if (hours < 9) return 3;
  return 4;
}

function renderContributionsGraph(attendanceData) {
  const graphWrapper = document.getElementById('graphWrapper');
  const tooltip = document.getElementById('graphTooltip');
  const contributionsCard = document.getElementById('contributionsCard');
  const graphSummary = document.getElementById('graphSummary');
  
  if (!attendanceData || attendanceData.length === 0) {
    contributionsCard.style.display = 'none';
    return;
  }
  
  contributionsCard.style.display = 'block';
  graphWrapper.innerHTML = '';
  
  const dailyHours = calculateDailyHours(attendanceData);
  
  // Calculate date range: last 365 days ending today
  const endDate = new Date();
  const startDate = new Date(endDate);
  startDate.setDate(startDate.getDate() - 364);
  
  // Adjust to start on Sunday
  const dayOffset = startDate.getDay();
  startDate.setDate(startDate.getDate() - dayOffset);
  
  // Group by month
  const months = [];
  let currentMonth = null;
  let currentWeeks = [];
  let currentWeek = [];
  let currentDate = new Date(startDate);
  
  let totalHours = 0;
  let totalDays = 0;
  
  while (currentDate <= endDate || currentWeek.length > 0) {
    const month = currentDate.getMonth();
    const dateStr = `${currentDate.getFullYear()}/${String(currentDate.getMonth() + 1).padStart(2, '0')}/${String(currentDate.getDate()).padStart(2, '0')}`;
    const hours = dailyHours[dateStr] || 0;
    const level = getLevel(hours);
    
    if (hours > 0) {
      totalHours += hours;
      totalDays++;
    }
    
    currentWeek.push({ date: dateStr, hours, level, fullDate: new Date(currentDate) });
    
    // If Sunday or end of range
    if (currentDate.getDay() === 6 || currentDate > endDate) {
      // Fill remaining days in week
      while (currentWeek.length < 7) {
        currentWeek.push(null);
      }
      
      currentWeeks.push(currentWeek);
      currentWeek = [];
      
      // Check if month changed
      const nextDate = new Date(currentDate);
      nextDate.setDate(nextDate.getDate() + 1);
      if (nextDate.getMonth() !== month || currentDate > endDate) {
        if (currentWeeks.length > 0) {
          months.push({
            month: month,
            year: currentDate.getFullYear(),
            weeks: currentWeeks
          });
          currentWeeks = [];
        }
      }
    }
    
    currentDate.setDate(currentDate.getDate() + 1);
    if (currentDate > endDate && currentWeek.length === 0) break;
  }
  
  // Render months
  months.forEach(monthData => {
    const monthDiv = document.createElement('div');
    monthDiv.className = 'graph-month';
    
    const monthLabel = document.createElement('div');
    monthLabel.className = 'month-label';
    const monthNames = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
    monthLabel.textContent = monthNames[monthData.month];
    monthDiv.appendChild(monthLabel);
    
    const weeksDiv = document.createElement('div');
    weeksDiv.className = 'graph-weeks';
    
    monthData.weeks.forEach(week => {
      const weekDiv = document.createElement('div');
      weekDiv.className = 'graph-week';
      
      week.forEach(day => {
        const dayDiv = document.createElement('div');
        dayDiv.className = 'graph-day';
        
        if (day) {
          dayDiv.setAttribute('data-level', day.level);
          dayDiv.setAttribute('data-date', day.date);
          dayDiv.setAttribute('data-hours', day.hours.toFixed(1));
          
          dayDiv.addEventListener('mouseenter', (e) => {
            const rect = dayDiv.getBoundingClientRect();
            const hours = parseFloat(dayDiv.getAttribute('data-hours'));
            const date = new Date(day.fullDate);
            const weekday = ['日', '月', '火', '水', '木', '金', '土'][date.getDay()];
            
            tooltip.textContent = `${day.date} (${weekday}): ${hours.toFixed(1)}時間`;
            tooltip.style.display = 'block';
            tooltip.style.left = (rect.left + rect.width / 2 - tooltip.offsetWidth / 2) + 'px';
            tooltip.style.top = (rect.top - tooltip.offsetHeight - 4) + 'px';
          });
          
          dayDiv.addEventListener('mouseleave', () => {
            tooltip.style.display = 'none';
          });
        } else {
          dayDiv.style.background = 'transparent';
        }
        
        weekDiv.appendChild(dayDiv);
      });
      
      weeksDiv.appendChild(weekDiv);
    });
    
    monthDiv.appendChild(weeksDiv);
    graphWrapper.appendChild(monthDiv);
  });
  
  // Summary
  const avgHours = totalDays > 0 ? (totalHours / totalDays).toFixed(1) : 0;
  graphSummary.textContent = `過去1年間: ${totalHours.toFixed(1)}時間 (${totalDays}日) | 平均: ${avgHours}時間/日`;
}

init();
