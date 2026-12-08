// ============================================================
// 小智首页（2026-11-16，用户草图）
// ------------------------------------------------------------
// 登录后的 `/` = 整页「小智」对话页：
//   · 左侧可收起气泡导航（三个点 = 收起/展开，不是退出；localStorage 记住状态）
//   · 主区顶部大球 → 介绍卡（一句开场白 + 建议 chips）→ 对话区
//   · 底部微信式输入框固定在主区下方
//   · 整页深绿/祖母绿渐变，与大球青绿色呼应；保留 P2/P3 香槟金 accent
// 对话主体复用 components/assistant.js 的 page 模式（消息/计划卡/状态机/记忆/ASR 全复用）。
// 只改 web/，不重启 3001（express.static 刷新即生效）。
//
// 2026-12-08（用户要求）：历史对话入口不放进左侧导航，改成**页面右上角 ⋯**，
// 点开从右侧滑出抽屉。会话 id 从 sessionStorage 改为 localStorage。
// 2026-12-08 晚（用户批准的第二轮）：抽屉加 搜索 / 分组（置顶·今天·昨天·更早）/
// 重命名 / 置顶 / 删除（软删到 trash）/ Ctrl+K 打开 / 手机全屏。
// 颜色全部走 app.css 的主题类（红线 29），内联样式只放定位与尺寸。
// ============================================================
import { navigate } from '../router.js';
import { t as tr } from '../i18n/index.js';
import { LangSwitch } from '../components/langSwitch.js';
import { ThemeToggle } from '../components/themeToggle.js';
import { Assistant } from '../components/assistant.js';

const { React } = window;
const html = window.htm.bind(React.createElement);
const { useEffect, useRef, useState } = React;

const RAIL_KEY = 'vs_rail_collapsed';
const SESSION_KEY = 'vs_xiaozhi_session';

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

// 今天 / 昨天 / 更早（本地时区，按自然日边界算）
function dayGroup(iso) {
  try {
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return 'earlier';
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (t >= startToday) return 'today';
    if (t >= startToday - 86400000) return 'yesterday';
    return 'earlier';
  } catch (e) {
    return 'earlier';
  }
}

// 内联样式只放定位 / 尺寸 / 排布；颜色全部交给主题类（红线 29）。
const S = {
  btn: { position: 'fixed', top: 16, right: 20, zIndex: 60, width: 34, height: 34, borderRadius: 17, padding: 0, fontSize: 16, lineHeight: 1, letterSpacing: 1, cursor: 'pointer' },
  mask: { position: 'fixed', inset: 0, zIndex: 55, background: 'rgba(0,0,0,.35)' },
  panel: { position: 'fixed', top: 0, right: 0, zIndex: 56, height: '100vh', display: 'flex', flexDirection: 'column' },
  head: { display: 'flex', alignItems: 'center', gap: 6, padding: '14px 12px 10px' },
  title: { flex: 1, fontSize: 13, fontWeight: 600 },
  newBtn: { padding: '4px 9px', borderRadius: 6, fontSize: 11, cursor: 'pointer' },
  close: { width: 24, height: 24, borderRadius: 12, fontSize: 14, lineHeight: 1, padding: 0, cursor: 'pointer' },
  searchWrap: { padding: '8px 10px 4px' },
  search: { flex: 1, minWidth: 0, boxSizing: 'border-box', padding: '6px 8px', borderRadius: 6, fontSize: 12, outline: 'none' },
  searchBtn: { width: 30, flex: '0 0 auto', borderRadius: 6, fontSize: 13, lineHeight: 1, padding: 0, cursor: 'pointer' },
  resultCount: { padding: '2px 12px 6px', fontSize: 10 },
  list: { flex: 1, overflowY: 'auto', padding: '4px 8px 12px', margin: 0, listStyle: 'none' },
  groupLabel: { padding: '10px 8px 4px', fontSize: 10, letterSpacing: '.08em', textTransform: 'uppercase' },
  item: { position: 'relative' },
  main: { width: '100%', textAlign: 'left', padding: '9px 62px 9px 10px', borderRadius: 8, margin: '2px 0', cursor: 'pointer', border: '1px solid transparent', boxSizing: 'border-box' },
  name: { fontSize: 12, lineHeight: 1.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  snippet: { marginTop: 2, fontSize: 11, lineHeight: 1.45, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' },
  meta: { marginTop: 3, fontSize: 10, display: 'flex', gap: 6 },
  actions: { position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', display: 'flex', gap: 2 },
  actBtn: { width: 20, height: 20, borderRadius: 5, fontSize: 11, lineHeight: 1, padding: 0, cursor: 'pointer' },
  renameInput: { width: '100%', boxSizing: 'border-box', padding: '4px 6px', borderRadius: 5, fontSize: 12 },
  hint: { padding: '18px 14px', fontSize: 12 }
};

// 把命中片段里的搜索词高亮（大小写不敏感）；返回 htm 节点数组。
function highlightParts(text, q) {
  const s = String(text || '');
  const query = String(q || '').trim();
  if (!query) return s;
  const re = new RegExp('(' + query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig');
  return s.split(re).map((p, i) => (i % 2 === 1
    ? html`<span className="text-accent">${p}</span>`
    : p));
}

function RailItem({ item, collapsed, foot = false }) {  return html`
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
  const [q, setQ] = useState('');
  // 2026-12-08：从搜索结果打开会话时，把搜索词交给对话区去「滚到命中并高亮」。
  const [focusQuery, setFocusQuery] = useState('');
  const [focusNonce, setFocusNonce] = useState(0);
  const [renaming, setRenaming] = useState(null);   // { id, value }
  const renamingRef = useRef(null);
  const qRef = useRef('');

  useEffect(() => {
    try { localStorage.setItem(SESSION_KEY, sessionId); } catch (e) { /* ignore */ }
  }, [sessionId]);

  // 搜索走服务端（覆盖全部消息正文，不只是首句）；250ms 防抖，避免每个按键都请求。
  const loadSessions = (query = '') => {
    let alive = true;
    setHistLoading(true);
    setHistError('');
    const url = '/api/assistant/sessions?limit=100'
      + (query ? '&q=' + encodeURIComponent(query) : '');
    fetch(url, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!alive) return;
        if (j && j.ok === true) setSessions(Array.isArray(j.sessions) ? j.sessions : []);
        else setHistError((j && (j.error || j.code)) || 'HTTP');
      })
      .catch((e) => { if (alive) setHistError((e && e.message) || String(e)); })
      .finally(() => { if (alive) setHistLoading(false); });
    return () => { alive = false; };
  };

  useEffect(() => {
    if (!histOpen) return undefined;
    qRef.current = q.trim();
    return loadSessions(qRef.current);
  }, [histOpen]);

  useEffect(() => {
    if (!histOpen) return undefined;
    const qt = q.trim();
    if (qt === qRef.current) return undefined;
    qRef.current = qt;
    const timer = setTimeout(() => { loadSessions(qt); }, qt ? 250 : 0);
    return () => clearTimeout(timer);
  }, [q, histOpen]);

  // Ctrl+K：随时打开/关闭历史抽屉（输入框里不抢）
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target && e.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA';
      if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
        e.preventDefault();
        setHistOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
        if (renamingRef.current) { setRenaming(null); return; }
        if (histOpen) setHistOpen(false);
        return;
      }
      void typing;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [histOpen]);

  const openSession = (id, query = '') => {
    if (!id) return;
    setSessionId(id);
    setFocusQuery(String(query || ''));
    setFocusNonce((n) => n + 1);
    setHistOpen(false);
  };
  const newChat = () => {
    setSessionId(makeSessionId());
    setFocusQuery('');
    setFocusNonce((n) => n + 1);
    setHistOpen(false);
  };

  const mutateSession = async (id, method, body) => {
    const r = await fetch('/api/assistant/sessions/' + encodeURIComponent(id), {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      credentials: 'same-origin',
      body: body ? JSON.stringify(body) : undefined
    });
    const j = await r.json().catch(() => null);
    if (!(j && j.ok === true)) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j;
  };

  const doPin = async (s) => {
    try { await mutateSession(s.id, 'POST', { pinned: !s.pinned }); loadSessions(); }
    catch (e) { setHistError((e && e.message) || String(e)); }
  };

  const doDelete = async (s) => {
    const name = s.title || s.preview || s.id;
    if (!window.confirm(tr('assistant.history.confirmDelete', { name }))) return;
    try { await mutateSession(s.id, 'DELETE'); loadSessions(); }
    catch (e) { setHistError((e && e.message) || String(e)); }
  };

  const commitRename = async () => {
    const cur = renaming;
    if (!cur) return;
    setRenaming(null);
    const value = String(cur.value || '').trim();
    if (value === (sessions.find((x) => x.id === cur.id) || {}).title) return;
    try { await mutateSession(cur.id, 'POST', { title: value }); loadSessions(); }
    catch (e) { setHistError((e && e.message) || String(e)); }
  };

  // 服务端已按 q 过滤（覆盖全部消息正文）；这里只按「最后一条消息时间」分组。
  // 不能用文件 updatedAt：改名/置顶会写盘并把 updatedAt 推到当前时间，
  // 于是「今天没聊过」的旧会话会假扮成「今天」（2026-12-08 用户报的现象）。
  const qt = q.trim();
  const groups = [
    { key: 'pinned', label: tr('assistant.history.pinned'), items: sessions.filter((s) => s.pinned) },
    { key: 'today', label: tr('assistant.history.today'), items: sessions.filter((s) => !s.pinned && dayGroup(s.lastActiveAt || s.updatedAt) === 'today') },
    { key: 'yesterday', label: tr('assistant.history.yesterday'), items: sessions.filter((s) => !s.pinned && dayGroup(s.lastActiveAt || s.updatedAt) === 'yesterday') },
    { key: 'earlier', label: tr('assistant.history.earlier'), items: sessions.filter((s) => !s.pinned && dayGroup(s.lastActiveAt || s.updatedAt) === 'earlier') }
  ].filter((g) => g.items.length > 0);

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
        <${Assistant} page=${true} sessionId=${sessionId} focusQuery=${focusQuery} focusNonce=${focusNonce} />
      </main>

      <button
        type="button"
        className="xz-hist-btn flex items-center justify-center bg-white/[.06] border border-white/[.10] text-ink"
        style=${histOpen ? { ...S.btn, display: 'none' } : S.btn}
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

          <div style=${S.searchWrap}>
            <div style=${{ display: 'flex', gap: 6 }}>
              <input
                type="search"
                className="xz-hist-search bg-white/[.04] border border-white/[.10] text-ink placeholder:text-ink3"
                style=${S.search}
                value=${q}
                placeholder=${tr('assistant.history.searchPlaceholder')}
                onChange=${(e) => setQ(e.target.value)}
                onKeyDown=${(e) => {
                  if (e.key === 'Enter') {
                    qRef.current = q.trim();
                    loadSessions(qRef.current);
                  }
                }}
                aria-label=${tr('assistant.history.searchPlaceholder')}
              />
              <button
                type="button"
                className="bg-white/[.06] border border-white/[.10] text-ink2"
                style=${S.searchBtn}
                onClick=${() => { qRef.current = q.trim(); loadSessions(qRef.current); }}
                title=${tr('assistant.history.search')}
                aria-label=${tr('assistant.history.search')}
              >⌕</button>
            </div>
          </div>

          ${histLoading && html`<div className="text-ink3" style=${S.hint}>${tr('assistant.history.loading')}</div>`}
          ${!histLoading && histError && html`<div className="text-danger" style=${S.hint}>${tr('assistant.history.error', { error: histError })}</div>`}
          ${!histLoading && !histError && qt && html`<div className="text-ink3" style=${S.resultCount}>${tr('assistant.history.results', { n: sessions.length })}</div>`}
          ${!histLoading && !histError && sessions.length === 0 && html`<div className="text-ink3" style=${S.hint}>${qt ? tr('assistant.history.noMatch') : tr('assistant.history.empty')}</div>`}

          <ul style=${S.list}>
            ${groups.map((g) => html`
              <li key=${'g-' + g.key}>
                <div className="text-ink3" style=${S.groupLabel}>${g.label}</div>
                <ul className="xz-sess-list" style=${{ listStyle: 'none', margin: 0, padding: 0 }}>
                  ${g.items.map((s) => html`
                    <li key=${s.id} className="xz-sess-item" style=${S.item}>
                      ${renaming && renaming.id === s.id ? html`
                        <input
                          className="xz-hist-search bg-white/[.06] border border-accent/40 text-ink"
                          style=${S.renameInput}
                          autoFocus
                          value=${renaming.value}
                          onChange=${(e) => setRenaming({ id: s.id, value: e.target.value })}
                          onKeyDown=${(e) => {
                            if (e.key === 'Enter') commitRename();
                            if (e.key === 'Escape') setRenaming(null);
                          }}
                          onBlur=${commitRename}
                          aria-label=${tr('assistant.history.rename')}
                        />
                      ` : html`
                        <button
                          type="button"
                          onClick=${() => openSession(s.id, qt)}
                          className=${'text-ink ' + (s.id === sessionId ? 'bg-accent/[.10] border-accent/40' : 'hover:bg-white/[.05]')}
                          style=${S.main}
                          title=${s.title || s.preview || s.id}
                        >
                          <div className="text-ink" style=${S.name}>${s.title || s.preview || s.id}</div>
                          ${qt && s.snippet ? html`
                            <div className="text-ink2" style=${S.snippet}>${highlightParts(s.snippet, qt)}</div>` : null}
                          <div className="text-ink3" style=${S.meta}>
                            <span>${fmtTime(s.lastActiveAt || s.updatedAt)}</span>
                            <span>·</span>
                            <span>${tr('assistant.history.count', { n: s.messages })}</span>
                            ${qt && s.matchedIn === 'content' ? html`
                              <span>·</span>
                              <span className="text-ink3">${tr('assistant.history.inContent')}</span>` : null}
                          </div>
                        </button>
                        <div className="xz-sess-actions" style=${S.actions}>
                          <button
                            type="button"
                            className="border border-white/[.10] bg-white/[.06] text-ink2"
                            style=${S.actBtn}
                            title=${tr('assistant.history.rename')}
                            aria-label=${tr('assistant.history.rename')}
                            onClick=${() => setRenaming({ id: s.id, value: s.title || '' })}
                          >✎</button>
                          <button
                            type="button"
                            className="border border-white/[.10] bg-white/[.06] text-ink2"
                            style=${S.actBtn}
                            title=${s.pinned ? tr('assistant.history.unpin') : tr('assistant.history.pin')}
                            aria-label=${s.pinned ? tr('assistant.history.unpin') : tr('assistant.history.pin')}
                            onClick=${() => doPin(s)}
                          >${s.pinned ? '★' : '☆'}</button>
                          <button
                            type="button"
                            className="border border-danger/30 bg-danger/[.06] text-danger"
                            style=${S.actBtn}
                            title=${tr('assistant.history.delete')}
                            aria-label=${tr('assistant.history.delete')}
                            onClick=${() => doDelete(s)}
                          >🗑</button>
                        </div>
                      `}
                    </li>`)}
                </ul>
              </li>`)}
          </ul>
        </aside>
      `}
    </div>
  `;
}
