/**
 * 考選部「考畢試題查詢平臺」頁面注入腳本（零外部依賴、Shadow DOM 完全隔離樣式）。
 */

(function initMoexQuickLaunch() {
  const HOST_ID = 'moex-exam-bank-quick-launch-host';
  if (document.getElementById(HOST_ID)) {
    return;
  }

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.position = 'fixed';
  host.style.right = '20px';
  host.style.bottom = '20px';
  host.style.zIndex = '2147483647';

  const shadow = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = `
    .launch-btn {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 12px 18px;
      border-radius: 9999px;
      border: 1px solid #0f766e;
      background: #0d9488;
      color: #ffffff;
      font-family: "Noto Sans TC", "Microsoft JhengHei UI", system-ui, sans-serif;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: 0.01em;
      cursor: pointer;
      box-shadow: 0 8px 24px rgba(13, 148, 136, 0.28);
      transition: background-color 160ms ease, transform 160ms ease;
    }
    .launch-btn:hover {
      background: #0f766e;
      transform: translateY(-1px);
    }
    .launch-btn:focus-visible {
      outline: 3px solid #ea580c;
      outline-offset: 2px;
    }
    .badge {
      padding: 2px 7px;
      border-radius: 9999px;
      background: #ea580c;
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
    }
    @media (prefers-reduced-motion: reduce) {
      .launch-btn { transition: none; }
      .launch-btn:hover { transform: none; }
    }
  `;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'launch-btn';
  btn.setAttribute('aria-label', '開啟國考刷題神器全頁工作台');
  btn.innerHTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
      <polyline points="7 10 12 15 17 10"/>
      <line x1="12" y1="15" x2="12" y2="3"/>
    </svg>
    <span>國考刷題神器：批次篩選與歸檔</span>
    <span class="badge">本機直連</span>
  `;

  btn.addEventListener('click', () => {
    const urlParams = new URLSearchParams(window.location.search);
    const adYear = Number.parseInt(urlParams.get('y') ?? '', 10);
    const yearRoc = Number.isInteger(adYear) && adYear > 1911 ? adYear - 1911 : undefined;
    chrome.runtime.sendMessage({ type: 'OPEN_WORKBENCH', yearRoc });
  });

  shadow.appendChild(style);
  shadow.appendChild(btn);
  document.body.appendChild(host);
})();
