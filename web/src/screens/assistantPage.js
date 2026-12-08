// ============================================================
// 小智首页（2026-11-16，用户草图）
// ------------------------------------------------------------
// 登录后的 `/` = 整页「小智」对话页：
//   · 左侧可收起气泡导航（三个点 = 收起/展开，不是退出；localStorage 记住状态）
//   · 主区顶部大球 → 介绍卡（一句开场白 + 建议 chips）→ 对话区
//   · 底部微信式输入框固定在主区下方
//   · 整页深绿/祖母绿渐变，与大球青绿色呼应；保留 P2/P3 香槟金 accent
// 六步创作向导仍在 /create（导航「创作」进入，功能不变）。
// 对话主体复用 components/assistant.js 的 page 模式（消息/计划卡/状态机/记忆/ASR 全复用）。
// 只改 web/，不重启 3001（express.static 刷新即生效）。
//
// 2026-12-08（用户要求）：历史对话入口不放进左侧导航，改成**页面右上角 ⋯**，
// 点开从右侧滑出抽屉。抽屉里列最近的真实会话（s_*），点一条切过去；含「新对话」。
// 会话 id 从 sessionStorage 改为 localStorage：关浏览器再开仍停在上一次那条对话。
//
// 2026-12-08 修：日间（light）下按钮/抽屉“消失”——上一版用了内联的深色值
// （深绿底 + color:inherit），绕过了主题变量。现在颜色一律用 app.css 里
// 已有的主题类（bg-s1 / text-ink / border-white/* / bg-accent/*），
// 内联样式只留定位与尺寸；日间夜间共用一套结构。
// ============================================================
import { navigate } from '../router.js';
import { t as tr } from '../i18n/index.js';
import { LangSwitch } from '../components/langSwitch.js';
import { ThemeToggle } from '../components/themeToggle.js';
import { Assistant } from '../components/assistant.js';

const { React } = window;
const html = window.htm.bind(React.createElement);
const { useEffect, useState } = React;

const RAIL_KEY = 'vs_rail_collapsed';
// 2026-12-08：会话 id 改存 localStorage（旧版是 sessionStorage，关标签页即失忆）。
const SESSION_KEY = 'vs_xiaozhi_session';

// 4 项：创作（2026-11-16 起默认 /create-smart 智能向导）/ 剪辑 / 库 / 设置（底部）
// 首页 = 小智，不占导航项；用户草图里的「库存」沿用现有文案「库」。旧六步向导仍在 /create 可回退。
const NAV = [
  { route: '/create-smart', labelKey: 'nav.create', icon: '◆', titleKey: 'nav.createTitle' },
  { route: '/edit', labelKey: 'nav.edit', icon: '✂', titleKey: 'nav.editTitle' },
  { route: '/library', labelKey: 'nav.library', icon: '▤', titleKey: 'nav.libraryTitle' }
];

function makeSessionId() {
  try {
    const rnd = (window.crypto && typeof window.crypto.randomUUID === 'function')
      ? window.crypto.randomUUID().replace(/-/g, '')
      : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    return 's_' + rnd;
  } catch (e) {
    return 's_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
}

// 读当前会话 id：优先 localStorage；兼容旧版 sessionStorage（升级后当前对话不丢）。
function loadSessionId() {
  try {
    let s = localStorage.getItem(SESSION_KEY);
    if (!s) {
      s = sessionStorage.getItem(SESSION_KEY) || '';
      if (s) localStorage.setItem(SESSION_KEY, s);
    }
    return s || makeSessionId();
  } catch (e) {
    return makeSessionId();
  }
}

// 列表里的时间：今天只显示 HH:mm，更早显示 M-D HH:mm。
function fmtTime(iso) {
  try {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    const sameDay = d.toDateString() === new Date().toDateString();
    return sameDay ? hm : (d.getMonth() + 1) + '-' + d.getDate() + ' ' + hm;
  } catch (e) {
    return '';
  }
}

// 内联样式只放“定位 / 尺寸 / 排布”；颜色全部交给 app.css 的主题类，
// 这样日间（html[data-theme=light]）和夜间自动同步，不会再出现“切日光就看不见”。
const S = {
  btn: { position: 'fixed', top: 16, right: 20, zIndex: 60, width: 34, height: 34, borderRadius: 17, padding: 0, fontSize: 16, lineHeight: 1, letterSpacing: 1, cursor: 'pointer' },
  mask: { position: 'fixed', inset: 0, zIndex: 55, background: 'rgba(0,0,0,.35)' },
  panel: { position: 'fixed', top: 0, right: 0, zIndex: 56, width: 300, maxWidth: '86vw', height: '100vh', display: 'flex', flexDirection: 'column' },
  head: { display: 'flex', alignItems: 'center', gap: 6, padding: '14px 12px 10px' },
  title: { flex: 1, fontSize: 13, fontWeight: 600 },
  newBtn: { padding: '4px 9px', borderRadius: 6, fontSize: 11, cursor: 'pointer' },
  close: { width: 24, height: 24, borderRadius: 12, fontSize: 14, lineHeight: 1, padding: 0, cursor: 'pointer' },
  list: { flex: 1, overflowY: 'auto', padding: '6px 8px 12px', margin: 0, listStyle: 'none' },
  item: { width: '100%', textAlign: 'left', padding: '9px 10px', borderRadius: 8, margin: '2px 0', cursor: 'pointer', border: '1px solid transparent' },
  preview: { fontSize: 12, lineHeight: 1.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  meta: { marginTop: 3, fontSize: 10, display: 'flex', gap: 6 },
  hint: { padding: '18px 14px', fontSize: 12 }
};

function RailItem({ item, collapsed, foot = false }) {
  return html`
    <button
      type="button"
      className="xz-nav-item"
      onClick=${() => navigate(item.route)}
      title=${collapsed ? item.label : (item.title || item.label)}
      aria-label=${item.label}
      data-route=${item.route}
    >
      <span className="xz-nav-ico" aria-hidden="true">${item.icon}</span>
      <span className="xz-nav-label">${item.label}</span>
    </button>
  `;
}

export function AssistantPage() {
  const [collapsed, setCollapsed] = useState(() => {
    // 默认收起（用户 2026-11-16 指定：首页要第三张截图那样，只留图标气泡）；
    // 点三个点展开后记住选择（vs_rail_collapsed=0）。
    try { return localStorage.getItem(RAIL_KEY) !== '0'; } catch (e) { return true; }
  });

  useEffect(() => {
    try { localStorage.setItem(RAIL_KEY, collapsed ? '1' : '0'); } catch (e) { /* ignore */ }
  }, [collapsed]);

  // ===== 2026-12-08：历史对话（右上角 ⋯ → 右侧抽屉）=====
  const [sessionId, setSessionId] = useState(loadSessionId);
  const [histOpen, setHistOpen] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histError, setHistError] = useState('');

  useEffect(() => {
    try { localStorage.setItem(SESSION_KEY, sessionId); } catch (e) { /* ignore */ }
  }, [sessionId]);

  useEffect(() => {
    if (!histOpen) return undefined;
    let alive = true;
    setHistLoading(true);
    setHistError('');
    fetch('/api/assistant/sessions?limit=50', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!alive) return;
        if (j && j.ok === true) setSessions(Array.isArray(j.sessions) ? j.sessions : []);
        else setHistError((j && (j.error || j.code)) || 'HTTP');
      })
      .catch((e) => { if (alive) setHistError((e && e.message) || String(e)); })
      .finally(() => { if (alive) setHistLoading(false); });
    return () => { alive = false; };
  }, [histOpen]);

  useEffect(() => {
    if (!histOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setHistOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [histOpen]);

  const openSession = (id) => {
    if (!id) return;
    setSessionId(id);
    setHistOpen(false);
  };
  const newChat = () => {
    setSessionId(makeSessionId());
    setHistOpen(false);
  };

  return html`
    <div className=${'xz-root' + (collapsed ? ' is-rail-collapsed' : '')}>
      <aside className=${'xz-rail' + (collapsed ? ' is-collapsed' : '')} aria-label=${tr('nav.mainAria')}>
        <div className="xz-rail-head">
          <div className="xz-brand">Video Studio</div>
          <button
            type="button"
            className="xz-dots"
            onClick=${() => setCollapsed((v) => !v)}
            aria-label=${collapsed ? tr('nav.expand') : tr('nav.collapse')}
            aria-expanded=${!collapsed}
            title=${collapsed ? tr('nav.expand') : tr('nav.collapse')}
          >•••</button>
        </div>

        <nav className="xz-nav">
          ${NAV.map((n) => html`<${RailItem} key=${n.route}
            item=${{ route: n.route, label: tr(n.labelKey), title: tr(n.titleKey), icon: n.icon }}
            collapsed=${collapsed} />`)}
        </nav>

        <div className="xz-rail-foot">
          <div style=${{ display: 'flex', flexDirection: collapsed ? 'column' : 'row', alignItems: 'center', gap: '6px', padding: '0 4px 8px', justifyContent: collapsed ? 'center' : 'flex-start' }}>
            <${LangSwitch} collapsed=${collapsed} />
            <${ThemeToggle} compact=${collapsed} />
          </div>
          <${RailItem}
            item=${{ route: '/settings', label: tr('nav.settings'), icon: '⚙', title: tr('nav.settings') }}
            collapsed=${collapsed}
            foot=${true}
          />
        </div>
      </aside>

      <main className="xz-main">
        <${Assistant} page=${true} sessionId=${sessionId} />
      </main>

      <button
        type="button"
        className="xz-hist-btn flex items-center justify-center bg-white/[.06] border border-white/[.10] text-ink"
        style=${S.btn}
        onClick=${() => setHistOpen((v) => !v)}
        title=${tr('assistant.history.open')}
        aria-label=${tr('assistant.history.open')}
        aria-expanded=${histOpen}
      >⋯</button>

      ${histOpen && html`
        <div style=${S.mask} onClick=${() => setHistOpen(false)} aria-hidden="true"></div>
        <aside
          className="xz-hist-panel drawer-in bg-s1 border-l border-white/[.10] shadow-[-16px_0_48px_rgba(0,0,0,.12)] text-ink"
          style=${S.panel}
          aria-label=${tr('assistant.history.title')}
        >
          <div className="border-b border-white/[.08]" style=${S.head}>
            <span className="text-ink" style=${S.title}>${tr('assistant.history.title')}</span>
            <button
              type="button"
              className="bg-accent/[.10] border border-accent/40 text-ink"
              style=${S.newBtn}
              onClick=${newChat}
            >＋ ${tr('assistant.history.newChat')}</button>
            <button
              type="button"
              className="border border-white/[.10] text-ink2"
              style=${S.close}
              onClick=${() => setHistOpen(false)}
              aria-label=${tr('assistant.history.close')}
            >×</button>
          </div>

          ${histLoading && html`<div className="text-ink3" style=${S.hint}>${tr('assistant.history.loading')}</div>`}
          ${!histLoading && histError && html`<div className="text-danger" style=${S.hint}>${tr('assistant.history.error', { error: histError })}</div>`}
          ${!histLoading && !histError && sessions.length === 0 && html`<div className="text-ink3" style=${S.hint}>${tr('assistant.history.empty')}</div>`}

          <ul style=${S.list}>
            ${sessions.map((s) => html`
              <li key=${s.id}>
                <button
                  type="button"
                  onClick=${() => openSession(s.id)}
                  className=${'text-ink ' + (s.id === sessionId ? 'bg-accent/[.10] border-accent/40' : 'hover:bg-white/[.05]')}
                  style=${S.item}
                  title=${s.preview || s.id}
                >
                  <div className="text-ink" style=${S.preview}>${s.preview || s.id}</div>
                  <div className="text-ink3" style=${S.meta}>
                    <span>${fmtTime(s.updatedAt)}</span>
                    <span>·</span>
                    <span>${tr('assistant.history.count', { n: s.messages })}</span>
                  </div>
                </button>
              </li>`)}
          </ul>
        </aside>
      `}
    </div>
  `;
}
