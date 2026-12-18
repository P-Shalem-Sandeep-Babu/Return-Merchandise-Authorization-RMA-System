/**
 * IntelliReturn Enterprise RMA Single-Page Application
 * State management, RBAC workspace routing, sidebar navigation, interactive modals,
 * slide-over inspection drawer, and toast notifications.
 */
(function (window, document) {
  'use strict';

  const Api = window.IntelliApi;
  const Charts = window.IntelliCharts;

  const state = {
    user: null,
    workspaces: [],
    workspaceSwitchEnabled: false,
    aiEngine: null,
    // Customer & Storefront
    shopProducts: [],
    shopSearch: '',
    shopCategory: 'ALL',
    shopSort: 'featured',
    shopView: 'catalog', // 'catalog' | 'wishlist'
    shopFilters: {
      priceBucket: 'ALL',
      brands: [],
      minRating: 0,
      noCostEmiOnly: false,
      returnableOnly: false,
    },
    heroSlide: 0,
    selectedVariants: {},
    cart: {},
    wishlist: [],
    recentlyViewed: [],
    walletBalance: 0,
    walletTransactions: [],
    applyStoreCredit: true,
    pendingOrderItems: null,
    customerOrders: [],
    customerRmas: [],
    customerAddresses: [],
    guestDeliverLoc: (() => { try { return localStorage.getItem('ir_deliver_loc') || 'Bengaluru 560066'; } catch { return 'Bengaluru 560066'; } })(),
    customerTab: 'shop', // 'shop' | 'all' | 'orders' | 'returns' | 'wallet' | 'addresses'
    selectedPhotoFile: null,
    // Admin
    adminAnalytics: null,
    adminWallets: null,
    adminCatalog: [],
    adminQueue: [],
    // Notifications
    notifications: [],
    unreadNotifications: 0,
    notifDropdownOpen: false,
    adminFilter: 'ALL',
    adminSearch: '',
    adminSortKey: 'created',
    adminSortDir: 'desc',
    adminCompact: false,
    adminSelectedIndex: -1,
    activeDrawerRma: null,
    // Warehouse
    warehouseInbound: [],
    warehouseScanned: null,
    warehouseInventory: null,
    warehouseAiSuggestion: null,
    warehouseUnboxingUrl: null,
    warehouseLastConfirm: null,
    // Overlays
    cmdkItems: [],
    cmdkActiveIndex: 0,
    lightboxZoomed: false,
  };

  // ============================================================================
  // Escaping, Formatters & Resilient Image Fallback
  // ============================================================================

  function getScopedPrefKey(base) {
    const uid = state.user?.id ? String(state.user.id) : 'guest';
    return `${base}_${uid}`;
  }

  function loadUserScopedPreferences() {
    try {
      state.wishlist = JSON.parse(localStorage.getItem(getScopedPrefKey('ir_wishlist')) || '[]');
    } catch {
      state.wishlist = [];
    }
    try {
      state.recentlyViewed = JSON.parse(localStorage.getItem(getScopedPrefKey('ir_recent')) || '[]');
    } catch {
      state.recentlyViewed = [];
    }
  }

  function saveUserScopedPreference(base, value) {
    try {
      localStorage.setItem(getScopedPrefKey(base), JSON.stringify(value));
    } catch {
      // Ignore storage quota errors
    }
  }

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeImageUrl(url) {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (
      trimmed.startsWith('/') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('blob:')
    ) {
      return trimmed;
    }
    return '';
  }

  function createFallbackSvgDataUri(title) {
    const label = String(title || 'No photo').slice(0, 22).replace(/[<>&"]/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"><rect width="320" height="240" fill="#F3F4F6"/><rect x="136" y="76" width="48" height="40" rx="6" fill="#E5E7EB" stroke="#9CA3AF" stroke-width="1.5"/><path d="M146 106l10-12 8 8 6-6 6 10" fill="none" stroke="#6B7280" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="151" cy="89" r="3" fill="#6B7280"/><text x="160" y="146" text-anchor="middle" fill="#6B7280" font-family="sans-serif" font-size="11" font-weight="500">${label}</text></svg>`;
    return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
  }

  const authImageBlobCache = new Map();

  function hydrateAuthImages(rootEl = document) {
    const token = Api.getToken();
    if (!token) return;
    rootEl.querySelectorAll('img[data-auth-src]').forEach((img) => {
      const authSrc = img.getAttribute('data-auth-src');
      if (!authSrc || img.dataset.authLoaded === authSrc) return;
      img.dataset.authLoaded = authSrc;
      if (authImageBlobCache.has(authSrc)) {
        img.src = authImageBlobCache.get(authSrc);
        return;
      }
      window.fetch(authSrc, { headers: { Authorization: `Bearer ${token}` } })
        .then((res) => (res.ok ? res.blob() : null))
        .then((blob) => {
          if (!blob) return;
          const objUrl = window.URL.createObjectURL(blob);
          authImageBlobCache.set(authSrc, objUrl);
          img.src = objUrl;
        })
        .catch(() => {
          // keep fallback SVG
        });
    });
  }

  function renderResilientImg(url, alt, fallbackTitle) {
    const fallback = createFallbackSvgDataUri(fallbackTitle || alt);
    const clean = safeImageUrl(url);
    if (clean && clean.startsWith('/api/uploads/')) {
      return `<img src="${esc(fallback)}" data-auth-src="${esc(clean)}" alt="${esc(alt)}" data-fallback="${esc(fallback)}" onerror="this.onerror=null;this.src=this.dataset.fallback;" />`;
    }
    const validSrc = clean || fallback;
    return `<img src="${esc(validSrc)}" alt="${esc(alt)}" referrerpolicy="no-referrer" data-fallback="${esc(fallback)}" onerror="this.onerror=null;this.src=this.dataset.fallback;" />`;
  }

  function formatMoney(amount) {
    const num = Number(amount || 0);
    return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return esc(iso);
    return d.toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  }

  function formatDateOnly(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return esc(iso);
    return d.toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  function formatPendingAge(rma) {
    if (!rma || !['PENDING_REVIEW', 'REQUESTED'].includes(rma.status)) return '';
    const createdMs = new Date(rma.createdAt).getTime();
    if (Number.isNaN(createdMs)) return '';
    const diffHrs = Math.max(1, Math.round((Date.now() - createdMs) / 3600000));
    if (diffHrs < 24) return `Waiting ${diffHrs}h`;
    const days = Math.floor(diffHrs / 24);
    const remHrs = diffHrs % 24;
    return remHrs > 0 ? `Waiting ${days}d ${remHrs}h` : `Waiting ${days}d`;
  }

  function getGstBreakdown(amount) {
    const gross = Number(amount || 0);
    const base = gross / 1.18;
    const gst = gross - base;
    return { base, gst };
  }

  function renderCopyBtn(value, label) {
    if (!value || value === 'N/A') return '';
    return `<button type="button" class="copy-btn" data-copy="${esc(value)}" title="Copy ${esc(label || value)}" aria-label="Copy ${esc(label || value)}">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
    </button>`;
  }

  function statusTone(status) {
    switch (status) {
      case 'AI_AUTO_APPROVED':
      case 'APPROVED':
      case 'RESOLVED':
        return 'tone-emerald';
      case 'PENDING_REVIEW':
      case 'REQUESTED':
        return 'tone-amber';
      case 'REJECTED':
        return 'tone-crimson';
      case 'IN_TRANSIT':
      case 'RECEIVED':
      case 'INSPECTED':
        return 'tone-blue';
      default:
        return 'tone-slate';
    }
  }

  function humanStatus(status) {
    switch (status) {
      case 'AI_AUTO_APPROVED': return 'AI Auto-Approved';
      case 'PENDING_REVIEW': return 'Pending Review';
      case 'IN_TRANSIT': return 'In Transit';
      case 'APPROVED': return 'Approved';
      case 'REJECTED': return 'Rejected';
      case 'RECEIVED': return 'Received';
      case 'INSPECTED': return 'Inspected';
      case 'RESOLVED': return 'Resolved';
      case 'REQUESTED': return 'Requested';
      default: return String(status || '').replace(/_/g, ' ');
    }
  }

  function humanReason(code) {
    switch (code) {
      case 'DAMAGED_IN_TRANSIT': return 'Damaged in transit';
      case 'DEFECTIVE': return 'Defective';
      case 'WRONG_ITEM': return 'Wrong item';
      case 'NOT_AS_DESCRIBED': return 'Not as described';
      case 'CHANGED_MIND': return 'Changed mind';
      default: return String(code || '').replace(/_/g, ' ');
    }
  }

  function renderStatusInline(status) {
    return `<span class="status-inline ${statusTone(status)}"><span class="status-dot" aria-hidden="true"></span>${esc(humanStatus(status))}</span>`;
  }

  function renderFraudScore(score) {
    const num = Math.round(Number(score || 0));
    if (num >= 70) {
      return `<span class="status-inline tone-crimson"><span class="mono">${num}</span> · High</span>`;
    }
    if (num >= 30) {
      return `<span class="status-inline tone-amber"><span class="mono">${num}</span> · Medium</span>`;
    }
    return `<span class="status-inline tone-emerald"><span class="mono">${num}</span> · Low</span>`;
  }

  function renderRecommendedAction(action) {
    switch (action) {
      case 'AUTO_APPROVE':
        return '<span class="code-label tone-emerald">AUTO_APPROVE</span>';
      case 'APPROVE_WITH_FEE':
        return '<span class="code-label tone-blue">APPROVE_WITH_FEE</span>';
      case 'ESCALATE_HUMAN':
        return '<span class="code-label tone-amber">ESCALATE_HUMAN</span>';
      case 'REJECT':
        return '<span class="code-label tone-crimson">REJECT</span>';
      default:
        return `<span class="code-label">${esc(action)}</span>`;
    }
  }

  // ============================================================================
  // Toast Notifications
  // ============================================================================

  function showToast(message, variant = 'info') {
    const stack = document.getElementById('toast-stack');
    if (!stack) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${variant}`;
    toast.innerHTML = `
      <span>${esc(message)}</span>
      <button type="button" class="toast-close" aria-label="Dismiss notification">&times;</button>
    `;
    const dismiss = () => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    };
    toast.querySelector('.toast-close').addEventListener('click', dismiss);
    stack.appendChild(toast);
    window.setTimeout(dismiss, variant === 'error' ? 6500 : 4000);
  }

  // ============================================================================
  // Shell, Sidebar & Mobile Drawer Controls
  // ============================================================================

  function openMobileSidebar() {
    document.getElementById('app-sidebar').classList.add('open');
    document.getElementById('sidebar-scrim').hidden = false;
  }

  function closeMobileSidebar() {
    document.getElementById('app-sidebar').classList.remove('open');
    document.getElementById('sidebar-scrim').hidden = true;
  }

  function renderAiEngineBadge() {
    const info = state.aiEngine;
    if (!info) return '';
    const isGemini = info.mode === 'GEMINI_VISION';
    const cls = isGemini ? 'ai-status-pill is-gemini' : 'ai-status-pill is-offline';
    const titleAttr = info.lastError ? ` title="${esc(info.lastError)}"` : '';
    return `<span class="${cls}"${titleAttr}><span class="status-dot" aria-hidden="true"></span>${esc(info.label || info.model)}</span>`;
  }

  function renderFraudSignalsHtml(signals) {
    if (!Array.isArray(signals) || signals.length === 0) return '';
    return `
      <div class="fraud-signals-list">
        ${signals.map((sig) => `<span class="fraud-signal-chip">${esc(sig)}</span>`).join('')}
      </div>
    `;
  }

  function getCartEntries() {
    const products = state.shopProducts || [];
    const entries = [];
    for (const [key, qty] of Object.entries(state.cart || {})) {
      if (!qty || qty <= 0) continue;
      const [productId, variantId] = key.split('::');
      const prod = products.find((p) => p.id === productId);
      if (!prod) continue;
      const variants = Array.isArray(prod.variants) ? prod.variants : [];
      const variant = (variantId && variants.find((v) => v.id === variantId)) || variants[0] || null;
      const unitPrice = variant ? Number(variant.price) : Number(prod.price);
      const imageUrl =
        (variant && Array.isArray(variant.images) && variant.images[0]) || prod.referenceImageUrl;
      entries.push({ key, prod, variant, unitPrice, qty, imageUrl });
    }
    return entries;
  }

  function openCartDrawer() {
    const backdrop = document.getElementById('cart-drawer-backdrop');
    if (!backdrop) return;
    backdrop.hidden = false;
    renderCartDrawer();
  }

  function closeCartDrawer() {
    const backdrop = document.getElementById('cart-drawer-backdrop');
    if (backdrop) backdrop.hidden = true;
  }

  function renderCartDrawer() {
    const body = document.getElementById('cart-drawer-body');
    const meta = document.getElementById('cart-drawer-meta');
    if (!body) return;

    const entries = getCartEntries();
    const totalItems = entries.reduce((s, e) => s + e.qty, 0);
    const subtotal = entries.reduce((s, e) => s + e.unitPrice * e.qty, 0);
    const isCustomer = state.user && state.user.role === 'CUSTOMER';
    const wallet = isCustomer ? Number(state.walletBalance || 0) : 0;
    const creditApplied =
      isCustomer && state.applyStoreCredit && wallet > 0 ? Math.min(wallet, subtotal) : 0;
    const netPayable = Math.max(0, subtotal - creditApplied);

    if (meta) {
      meta.textContent = `${totalItems} item${totalItems === 1 ? '' : 's'} in cart`;
    }

    if (entries.length === 0) {
      body.innerHTML = `
        <div class="empty-state" style="margin-top:20px;">
          <h3>Your cart is empty</h3>
          <p>Add smartphones, laptops, or desk essentials from the storefront.</p>
          <button type="button" class="btn btn-primary btn-sm" id="cart-browse-btn" style="margin-top:10px;">Browse Catalog</button>
        </div>
      `;
      document.getElementById('cart-browse-btn')?.addEventListener('click', closeCartDrawer);
      return;
    }

    body.innerHTML = `
      <div class="cart-drawer-items">
        ${entries
          .map(
            (e) => `
          <div class="cart-item-row">
            <div class="cart-item-thumb">${renderResilientImg(e.imageUrl, e.prod.name, e.prod.sku)}</div>
            <div class="cart-item-info">
              <div class="cart-item-title">${esc(e.prod.name)}</div>
              ${e.variant ? `<div class="cart-item-var">${esc(e.variant.name)} · ${esc(e.variant.storage)}</div>` : ''}
              <div class="cart-item-price mono">${formatWholeMoney(e.unitPrice)} × ${e.qty} = <strong>${formatWholeMoney(e.unitPrice * e.qty)}</strong></div>
              <div class="cart-qty-ctrl">
                <button type="button" class="cart-qty-btn" data-cart-dec="${esc(e.key)}" aria-label="Decrease quantity">−</button>
                <span class="mono" style="min-width:20px;text-align:center;">${e.qty}</span>
                <button type="button" class="cart-qty-btn" data-cart-inc="${esc(e.key)}" aria-label="Increase quantity">+</button>
                <button type="button" class="link-btn" data-cart-rm="${esc(e.key)}" style="margin-left:auto;color:#B91C1C;">Remove</button>
              </div>
            </div>
          </div>
        `
          )
          .join('')}
      </div>

      ${
        isCustomer && wallet > 0
          ? `
        <label class="cart-wallet-box">
          <input type="checkbox" id="cart-toggle-wallet" ${state.applyStoreCredit ? 'checked' : ''} />
          <div>
            <strong>Apply Store Credit Wallet (${formatMoney(wallet)})</strong>
            <div class="section-caption">Saves ${formatMoney(creditApplied)} on this order</div>
          </div>
        </label>
      `
          : isCustomer
            ? `<div class="callout-subtle" style="margin-top:12px;">Store Credit Wallet: <strong>₹0.00</strong> (Choose Store Credit on returns for +10% bonus!)</div>`
            : `<div class="callout-subtle" style="margin-top:12px;">Sign in with your <code class="mono">@gmail.com</code> account to checkout and apply Store Credit.</div>`
      }

      <div class="cart-summary-box">
        <div class="cart-sum-row"><span>Items Subtotal</span><span class="mono">${formatWholeMoney(subtotal)}</span></div>
        ${
          creditApplied > 0
            ? `<div class="cart-sum-row is-credit"><span>Store Credit Applied</span><span class="mono">−${formatMoney(creditApplied)}</span></div>`
            : ''
        }
        <div class="cart-sum-row is-total"><span>Total Payable</span><span class="mono">${formatMoney(netPayable)}</span></div>
      </div>

      <div style="display:flex;gap:10px;margin-top:14px;">
        <button type="button" class="btn btn-secondary" id="cart-clear-all" style="flex:0 0 auto;">Clear</button>
        <button type="button" class="btn-ecom-buy" id="cart-place-order" style="flex:1;">Place Order (${formatMoney(netPayable)})</button>
      </div>
    `;

    body.querySelectorAll('[data-cart-dec]').forEach((b) => {
      b.addEventListener('click', () => {
        const k = b.dataset.cartDec;
        const cur = Number(state.cart[k] || 0);
        if (cur <= 1) delete state.cart[k];
        else state.cart[k] = cur - 1;
        renderStoreNavbar();
        renderCartDrawer();
        if (!state.user || state.customerTab === 'shop') renderShopHome(document.getElementById('portal-root'));
      });
    });

    body.querySelectorAll('[data-cart-inc]').forEach((b) => {
      b.addEventListener('click', () => {
        const k = b.dataset.cartInc;
        state.cart[k] = Number(state.cart[k] || 0) + 1;
        renderStoreNavbar();
        renderCartDrawer();
        if (!state.user || state.customerTab === 'shop') renderShopHome(document.getElementById('portal-root'));
      });
    });

    body.querySelectorAll('[data-cart-rm]').forEach((b) => {
      b.addEventListener('click', () => {
        delete state.cart[b.dataset.cartRm];
        renderStoreNavbar();
        renderCartDrawer();
        if (!state.user || state.customerTab === 'shop') renderShopHome(document.getElementById('portal-root'));
      });
    });

    document.getElementById('cart-toggle-wallet')?.addEventListener('change', (ev) => {
      state.applyStoreCredit = Boolean(ev.target.checked);
      renderCartDrawer();
    });

    document.getElementById('cart-clear-all')?.addEventListener('click', () => {
      state.cart = {};
      renderStoreNavbar();
      renderCartDrawer();
      if (!state.user || state.customerTab === 'shop') renderShopHome(document.getElementById('portal-root'));
    });

    document.getElementById('cart-place-order')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Placing Order...';
      const items = entries.map((e) => ({
        productId: e.prod.id,
        variantId: e.variant ? e.variant.id : undefined,
        quantity: e.qty,
      }));
      closeCartDrawer();
      await checkoutCartItems(items, Boolean(state.applyStoreCredit));
    });
  }

  function renderStoreNavbar() {
    const navBar = document.getElementById('store-navbar');
    if (!navBar) return;

    const products = state.shopProducts || [];
    const rawCats = Array.from(new Set(products.map((p) => p.category)));
    const categoryOrder = ['Smartphones', 'Appliances', 'Sports & Cycles', 'Fashion & Dresses', 'Wearables', 'Laptops', 'Displays', 'Audio Hardware', 'Peripherals', 'Accessories', 'Personal Hygiene'];
    rawCats.sort((a, b) => {
      const ia = categoryOrder.indexOf(a);
      const ib = categoryOrder.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    const categories = ['ALL', ...rawCats];

    const cartCount = Object.values(state.cart || {}).reduce((s, q) => s + Number(q || 0), 0);
    const isCustomer = state.user && state.user.role === 'CUSTOMER';

    navBar.innerHTML = `
      <div class="store-nav-main">
        <div class="store-nav-inner">
          <a href="#top" class="store-brand" id="store-brand-home">
            <span class="brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <rect width="24" height="24" rx="6" fill="#FACC15"/>
                <path d="M7.5 12.2L10.6 15.2L16.8 8.8" stroke="#111827" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </span>
            <span class="store-brand-text">IntelliReturn<span class="store-brand-tld">.in</span></span>
          </a>

          <div class="store-deliver-wrap" style="position:relative;">
            <button type="button" class="store-deliver" id="store-deliver-btn" title="Manage delivery address">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
              <div>
                <span class="store-deliver-top">Deliver to</span>
                <strong class="store-deliver-loc">${esc((() => {
                  const def = (state.customerAddresses || []).find((a) => a.isDefault) || (state.customerAddresses || [])[0];
                  return def ? `${def.city} ${def.pincode}` : state.guestDeliverLoc;
                })())}</strong>
              </div>
            </button>
            <div class="store-deliver-popover" id="store-deliver-popover" hidden>
              <div style="font-size:12px;font-weight:600;margin-bottom:6px;color:#111827;">Update delivery pincode</div>
              <form id="store-deliver-form" style="display:flex;gap:6px;">
                <input type="text" id="store-deliver-input" class="checkout-input" maxlength="6" placeholder="e.g. 560066" value="${esc(state.guestDeliverLoc)}" style="width:120px;padding:6px 8px;font-size:12.5px;" />
                <button type="submit" class="btn btn-primary btn-sm">Apply</button>
              </form>
            </div>
          </div>

          <div class="store-search-box" id="store-search-wrap">
            <select id="store-nav-cat-select" class="store-search-select" aria-label="Search category">
              ${categories
                .map(
                  (c) =>
                    `<option value="${esc(c)}" ${state.shopCategory === c ? 'selected' : ''}>${esc(c === 'ALL' ? 'All' : c)}</option>`
                )
                .join('')}
            </select>
            <input
              type="search"
              id="store-nav-search"
              class="store-search-input"
              placeholder="Search for Washing Machine, Cycle, Dress, MacBook, iPhone..."
              value="${esc(state.shopSearch)}"
              autocomplete="off"
              aria-label="Search IntelliReturn store"
            />
            <button type="button" class="store-search-btn" id="store-nav-search-btn" aria-label="Search">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </button>
            <div class="store-search-suggest" id="store-search-suggest" hidden></div>
          </div>

          <div class="store-nav-right">
            ${
              isCustomer
                ? `
              <button type="button" class="store-nav-link" id="store-btn-account">
                <span class="store-nav-kicker">Hello, ${esc(state.user.fullName.split(' ')[0])}</span>
                <strong class="store-nav-strong">Account · Sign out</strong>
              </button>
              <button type="button" class="store-nav-link ${state.customerTab === 'orders' ? 'is-active' : ''}" id="store-btn-orders">
                <span class="store-nav-kicker">Delivered</span>
                <strong class="store-nav-strong">Orders (${state.customerOrders.length})</strong>
              </button>
              <button type="button" class="store-nav-link ${state.customerTab === 'returns' ? 'is-active' : ''}" id="store-btn-returns">
                <span class="store-nav-kicker">AI Tracker</span>
                <strong class="store-nav-strong">Returns (${state.customerRmas.length})</strong>
              </button>
              <button type="button" class="wallet-pill mono ${state.customerTab === 'wallet' ? 'is-active' : ''}" id="store-btn-wallet" title="View Store Credit Wallet & History">Wallet ${formatWholeMoney(state.walletBalance || 0)}</button>
              ${renderNotifBellHtml(true)}
            `
                : `
              <button type="button" class="store-nav-link" id="store-btn-signin">
                <span class="store-nav-kicker">Hello, Guest</span>
                <strong class="store-nav-strong">Sign in / Register</strong>
              </button>
              <button type="button" class="store-nav-link" id="store-btn-guest-returns">
                <span class="store-nav-kicker">Orders &amp;</span>
                <strong class="store-nav-strong">AI Returns</strong>
              </button>
            `
            }
            <button type="button" class="store-nav-link ${state.shopView === 'wishlist' ? 'is-active' : ''}" id="store-btn-wishlist" title="Saved Wishlist">
              <span class="store-nav-kicker">Saved</span>
              <strong class="store-nav-strong">♥ Wishlist (${(state.wishlist || []).length})</strong>
            </button>
            <button type="button" class="store-cart-btn" id="store-btn-cart">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg>
              <span class="store-cart-count">${cartCount}</span>
              <span class="store-cart-label">Cart</span>
            </button>
          </div>
        </div>
      </div>

      <div class="store-nav-sub">
        <div class="store-nav-sub-inner">
          <button type="button" class="store-sub-item ${(!isCustomer || state.customerTab === 'shop') && state.shopCategory === 'ALL' ? 'active' : ''}" data-nav-cat="ALL">All Deals</button>
          ${rawCats
            .map(
              (c) =>
                `<button type="button" class="store-sub-item ${(!isCustomer || state.customerTab === 'shop') && state.shopCategory === c ? 'active' : ''}" data-nav-cat="${esc(c)}">${esc(c)}</button>`
            )
            .join('')}
          ${
            isCustomer
              ? `
            <span class="store-sub-sep" aria-hidden="true"></span>
            <button type="button" class="store-sub-item ${state.customerTab === 'all' ? 'active' : ''}" data-nav-tab="all">My Overview</button>
            <button type="button" class="store-sub-item ${state.customerTab === 'orders' ? 'active' : ''}" data-nav-tab="orders">My Orders</button>
            <button type="button" class="store-sub-item ${state.customerTab === 'returns' ? 'active' : ''}" data-nav-tab="returns">Returns &amp; Exchanges</button>
            <button type="button" class="store-sub-item ${state.customerTab === 'wallet' ? 'active' : ''}" data-nav-tab="wallet">Wallet (${formatWholeMoney(state.walletBalance || 0)})</button>
            <button type="button" class="store-sub-item ${state.customerTab === 'addresses' ? 'active' : ''}" data-nav-tab="addresses">Address Book</button>
          `
              : ''
          }
        </div>
      </div>
    `;

    document.getElementById('store-deliver-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isCustomer) {
        state.customerTab = 'addresses';
        updateShellChrome();
        renderCustomerPortal();
      } else {
        const pop = document.getElementById('store-deliver-popover');
        if (pop) {
          pop.hidden = !pop.hidden;
          if (!pop.hidden) {
            document.getElementById('store-deliver-input')?.focus();
          }
        }
      }
    });

    document.getElementById('store-deliver-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = String(document.getElementById('store-deliver-input')?.value || '').trim();
      if (!raw) return;
      state.guestDeliverLoc = raw;
      try { localStorage.setItem('ir_deliver_loc', state.guestDeliverLoc); } catch {}
      renderStoreNavbar();
      showToast(`Delivery location updated to ${state.guestDeliverLoc}`, 'success');
    });

    document.getElementById('store-brand-home')?.addEventListener('click', (e) => {
      e.preventDefault();
      state.shopCategory = 'ALL';
      state.shopSearch = '';
      state.shopSort = 'featured';
      state.shopView = 'catalog';
      state.shopFilters = { priceBucket: 'ALL', brands: [], minRating: 0, noCostEmiOnly: false, returnableOnly: false };
      if (isCustomer) {
        state.customerTab = 'shop';
        updateShellChrome();
        renderCustomerPortal();
      } else {
        renderStoreNavbar();
        renderShopHome(document.getElementById('portal-root'));
      }
    });

    const navSearch = document.getElementById('store-nav-search');
    const navCatSelect = document.getElementById('store-nav-cat-select');
    const suggestBox = document.getElementById('store-search-suggest');

    let suggestActiveIdx = -1;

    const updateSuggestHighlight = () => {
      if (!suggestBox) return;
      const items = suggestBox.querySelectorAll('[data-suggest-pdp]');
      items.forEach((el, idx) => el.classList.toggle('active', idx === suggestActiveIdx));
    };

    const renderSearchSuggestions = (rawQ) => {
      if (!suggestBox) return;
      suggestActiveIdx = -1;
      const q = String(rawQ || '').trim().toLowerCase();
      if (!q) {
        suggestBox.hidden = true;
        suggestBox.innerHTML = '';
        return;
      }
      const matches = (state.shopProducts || [])
        .filter((p) => {
          const catOk = state.shopCategory === 'ALL' || p.category === state.shopCategory;
          return (
            catOk &&
            (p.name.toLowerCase().includes(q) ||
              (p.brand || '').toLowerCase().includes(q) ||
              p.category.toLowerCase().includes(q) ||
              p.sku.toLowerCase().includes(q))
          );
        })
        .slice(0, 6);

      if (matches.length === 0) {
        suggestBox.innerHTML = `<div class="suggest-empty">No instant matches for "${esc(rawQ)}"</div>`;
        suggestBox.hidden = false;
        return;
      }

      suggestBox.innerHTML = matches
        .map(
          (p) => `
          <button type="button" class="suggest-item" data-suggest-pdp="${esc(p.id)}" role="option">
            <span class="suggest-thumb">${renderResilientImg(p.referenceImageUrl, p.name, p.sku)}</span>
            <span class="suggest-meta">
              <strong>${esc(p.name)}</strong>
              <span>${esc(p.brand || p.category)} · ${esc(p.category)}</span>
            </span>
            <span class="suggest-price mono">${formatWholeMoney(p.price)}</span>
          </button>
        `
        )
        .join('');
      suggestBox.hidden = false;

      suggestBox.querySelectorAll('[data-suggest-pdp]').forEach((btn) => {
        btn.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          suggestBox.hidden = true;
          openProductDetail(btn.dataset.suggestPdp);
        });
      });
    };

    const applyStoreSearch = () => {
      state.shopSearch = navSearch ? navSearch.value : '';
      state.shopCategory = navCatSelect ? navCatSelect.value : 'ALL';
      state.shopView = 'catalog';
      if (isCustomer && state.customerTab !== 'shop') {
        state.customerTab = 'shop';
        updateShellChrome();
        renderCustomerPortal();
      } else {
        renderShopHome(document.getElementById('portal-root'));
      }
    };
    navSearch?.addEventListener('input', () => {
      const pos = navSearch.selectionStart;
      const val = navSearch.value;
      applyStoreSearch();
      const next = document.getElementById('store-nav-search');
      if (next) {
        next.focus();
        if (typeof pos === 'number') next.setSelectionRange(pos, pos);
        renderSearchSuggestions(val);
      }
    });
    navSearch?.addEventListener('keydown', (e) => {
      if (!suggestBox || suggestBox.hidden) return;
      const items = suggestBox.querySelectorAll('[data-suggest-pdp]');
      if (items.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        suggestActiveIdx = (suggestActiveIdx + 1) % items.length;
        updateSuggestHighlight();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        suggestActiveIdx = (suggestActiveIdx - 1 + items.length) % items.length;
        updateSuggestHighlight();
      } else if (e.key === 'Enter' && suggestActiveIdx >= 0 && items[suggestActiveIdx]) {
        e.preventDefault();
        const pid = items[suggestActiveIdx].dataset.suggestPdp;
        suggestBox.hidden = true;
        openProductDetail(pid);
      } else if (e.key === 'Escape') {
        suggestBox.hidden = true;
        suggestActiveIdx = -1;
      }
    });
    navSearch?.addEventListener('focus', () => {
      if (navSearch.value.trim()) renderSearchSuggestions(navSearch.value);
    });
    navSearch?.addEventListener('blur', () => {
      setTimeout(() => {
        const box = document.getElementById('store-search-suggest');
        if (box) box.hidden = true;
      }, 150);
    });
    navCatSelect?.addEventListener('change', applyStoreSearch);
    document.getElementById('store-nav-search-btn')?.addEventListener('click', applyStoreSearch);

    document.getElementById('store-btn-signin')?.addEventListener('click', openAuthModal);
    document.getElementById('store-btn-guest-returns')?.addEventListener('click', openAuthModal);
    document.getElementById('store-btn-account')?.addEventListener('click', () => {
      Api.clearSession();
      state.user = null;
      state.cart = {};
      loadUserScopedPreferences();
      showToast('Signed out.', 'info');
      routeActivePortal();
    });
    document.getElementById('store-btn-orders')?.addEventListener('click', () => {
      state.customerTab = 'orders';
      updateShellChrome();
      renderCustomerPortal();
    });
    document.getElementById('store-btn-returns')?.addEventListener('click', () => {
      state.customerTab = 'returns';
      updateShellChrome();
      renderCustomerPortal();
    });
    document.getElementById('store-btn-wallet')?.addEventListener('click', () => {
      state.customerTab = 'wallet';
      updateShellChrome();
      renderCustomerPortal();
    });
    document.getElementById('store-btn-wishlist')?.addEventListener('click', () => {
      state.shopView = 'wishlist';
      if (isCustomer) {
        state.customerTab = 'shop';
        updateShellChrome();
        renderCustomerPortal();
      } else {
        renderStoreNavbar();
        renderShopHome(document.getElementById('portal-root'));
      }
    });
    document.getElementById('store-btn-cart')?.addEventListener('click', () => {
      openCartDrawer();
    });

    navBar.querySelectorAll('[data-nav-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.shopCategory = btn.dataset.navCat;
        state.shopView = 'catalog';
        if (isCustomer) {
          state.customerTab = 'shop';
          updateShellChrome();
          renderCustomerPortal();
        } else {
          renderStoreNavbar();
          renderShopHome(document.getElementById('portal-root'));
        }
      });
    });

    navBar.querySelectorAll('[data-nav-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.customerTab = btn.dataset.navTab;
        updateShellChrome();
        renderCustomerPortal();
      });
    });
  }

  function updateShellChrome() {
    const shellEl = document.getElementById('app-shell');
    const storeNavEl = document.getElementById('store-navbar');
    const identityEl = document.getElementById('user-identity');
    const nameEl = document.getElementById('active-user-name');
    const roleEl = document.getElementById('active-user-role');
    const logoutBtn = document.getElementById('btn-logout');
    const authBtn = document.getElementById('btn-open-auth');
    const navEl = document.getElementById('sidebar-nav');
    const topRightEl = document.getElementById('topbar-actions');

    const isStorefrontMode = !state.user || state.user.role === 'CUSTOMER';
    if (shellEl) shellEl.classList.toggle('is-storefront-mode', isStorefrontMode);
    if (storeNavEl) {
      storeNavEl.hidden = !isStorefrontMode;
      if (isStorefrontMode) renderStoreNavbar();
    }

    if (!state.user) {
      identityEl.hidden = true;
      logoutBtn.hidden = true;
      authBtn.textContent = 'Sign in / Register';
      navEl.innerHTML = '';
      return;
    }

    identityEl.hidden = false;
    nameEl.textContent = state.user.fullName;
    roleEl.textContent = state.user.role;
    logoutBtn.hidden = false;
    authBtn.textContent = 'Switch account';

    if (state.user.role === 'CUSTOMER') {
      navEl.innerHTML = `
        <div class="nav-group-label">Customer</div>
        <button type="button" class="nav-item ${state.customerTab === 'shop' ? 'active' : ''}" data-cust-tab="shop">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
            <span>Shop Store</span>
          </span>
          <span class="nav-count">${state.shopProducts.length}</span>
        </button>
        <button type="button" class="nav-item ${state.customerTab === 'all' ? 'active' : ''}" data-cust-tab="all">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
            <span>Overview</span>
          </span>
        </button>
        <button type="button" class="nav-item ${state.customerTab === 'orders' ? 'active' : ''}" data-cust-tab="orders">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>
            <span>My Orders</span>
          </span>
          <span class="nav-count">${state.customerOrders.length}</span>
        </button>
        <button type="button" class="nav-item ${state.customerTab === 'addresses' ? 'active' : ''}" data-cust-tab="addresses">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
            <span>Address Book</span>
          </span>
          <span class="nav-count">${(state.customerAddresses || []).length}</span>
        </button>
        <button type="button" class="nav-item ${state.customerTab === 'returns' ? 'active' : ''}" data-cust-tab="returns">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>
            <span>Returns Tracker</span>
          </span>
          <span class="nav-count">${state.customerRmas.length}</span>
        </button>
      `;
      topRightEl.innerHTML = `
        <button type="button" class="topbar-cmdk-btn" id="btn-open-cmdk" aria-label="Open quick search">
          <span>Search / Jump</span>
          <kbd class="kbd-hint">⌘K</kbd>
        </button>
        <span class="page-meta-inline topbar-user-name">${esc(state.user.fullName)}</span>
      `;
    } else if (state.user.role === 'SUPPORT_AGENT' || state.user.role === 'ADMIN') {
      const pending = state.adminAnalytics ? state.adminAnalytics.pendingReviewCount : 0;
      const aiAutoApproved = state.adminAnalytics
        ? (state.adminAnalytics.aiAutoApprovedQueueCount ?? 0)
        : 0;
      const highRisk = state.adminAnalytics ? state.adminAnalytics.highRiskFraudCount : 0;
      navEl.innerHTML = `
        <div class="nav-group-label">Support Operations</div>
        <button type="button" class="nav-item ${state.adminFilter === 'ALL' ? 'active' : ''}" data-side-filter="ALL">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
            <span>All RMAs</span>
          </span>
          <span class="nav-count">${state.adminAnalytics ? state.adminAnalytics.totalRmas : 0}</span>
        </button>
        <button type="button" class="nav-item ${state.adminFilter === 'PENDING_REVIEW' ? 'active' : ''}" data-side-filter="PENDING_REVIEW">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            <span>Pending Review</span>
          </span>
          <span class="nav-count">${pending}</span>
        </button>
        <button type="button" class="nav-item ${state.adminFilter === 'AI_AUTO_APPROVED' ? 'active' : ''}" data-side-filter="AI_AUTO_APPROVED">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
            <span>AI Auto-Approved</span>
          </span>
          <span class="nav-count">${aiAutoApproved}</span>
        </button>
        <button type="button" class="nav-item ${state.adminFilter === 'HIGH_RISK' ? 'active' : ''}" data-side-filter="HIGH_RISK">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            <span>High-Risk Fraud</span>
          </span>
          <span class="nav-count">${highRisk}</span>
        </button>
        <div class="nav-group-label" style="margin-top:10px;">Retention &amp; Credits</div>
        <button type="button" class="nav-item ${state.adminFilter === 'WALLETS' ? 'active' : ''}" data-side-filter="WALLETS">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M16 12h4"/></svg>
            <span>Customer Wallets</span>
          </span>
          <span class="nav-count">${state.adminWallets ? state.adminWallets.customerCount : ''}</span>
        </button>
        <button type="button" class="nav-item ${state.adminFilter === 'CATALOG' ? 'active' : ''}" data-side-filter="CATALOG">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>
            <span>Catalog &amp; Inventory</span>
          </span>
          <span class="nav-count">${(state.adminCatalog || []).length || ''}</span>
        </button>
      `;
      topRightEl.innerHTML = `
        ${renderNotifBellHtml(false)}
        <button type="button" class="topbar-cmdk-btn" id="btn-open-cmdk" aria-label="Open quick search">
          <span>Search / Jump</span>
          <kbd class="kbd-hint">⌘K</kbd>
        </button>
        <span class="page-meta-inline topbar-user-name">${esc(state.user.fullName)}</span>
      `;
    } else if (state.user.role === 'WAREHOUSE_OPS') {
      navEl.innerHTML = `
        <div class="nav-group-label">Warehouse · Gate 4B</div>
        <button type="button" class="nav-item active" data-wh-nav="dock">
          <span class="nav-item-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="12" x2="17" y2="12"/></svg>
            <span>Dock Receiving</span>
          </span>
          <span class="nav-count">${state.warehouseInbound.length}</span>
        </button>
      `;
      topRightEl.innerHTML = `
        ${renderNotifBellHtml(false)}
        <button type="button" class="topbar-cmdk-btn" id="btn-open-cmdk" aria-label="Open quick search">
          <span>Search / Jump</span>
          <kbd class="kbd-hint">⌘K</kbd>
        </button>
        <span class="page-meta-inline topbar-user-name">${esc(state.user.fullName)}</span>
      `;
    }

    bindNotifBell(document);
    const cmdkBtn = document.getElementById('btn-open-cmdk');
    if (cmdkBtn) cmdkBtn.addEventListener('click', openCmdk);
  }

  function renderLoadingSkeleton() {
    document.getElementById('portal-root').innerHTML = `
      <div class="skeleton-stack" aria-busy="true" aria-label="Loading workspace">
        <div class="skeleton-line" style="width: 220px; height: 22px;"></div>
        <div class="skeleton-block"></div>
        <div class="skeleton-block"></div>
      </div>
    `;
  }

  async function loadPublicShop() {
    renderLoadingSkeleton();
    try {
      const products = await Api.getShopProducts();
      state.shopProducts = Array.isArray(products) ? products : [];
      updateShellChrome();
      renderShopHome(document.getElementById('portal-root'));
    } catch {
      document.getElementById('portal-root').innerHTML = `
        <div class="empty-state">
          <h3>Unable to load storefront</h3>
          <p>Check server connectivity or sign in to continue.</p>
          <button type="button" class="btn btn-primary" id="btn-empty-signin">Sign in</button>
        </div>
      `;
      document.getElementById('btn-empty-signin')?.addEventListener('click', openAuthModal);
    }
  }

  async function routeActivePortal() {
    Charts.destroyCharts();
    updateShellChrome();

    if (!state.user) {
      await loadPublicShop();
      return;
    }

    renderLoadingSkeleton();

    if (state.user.role === 'CUSTOMER') {
      await loadCustomerPortal();
    } else if (state.user.role === 'SUPPORT_AGENT' || state.user.role === 'ADMIN') {
      await loadAdminPortal();
    } else if (state.user.role === 'WAREHOUSE_OPS') {
      await loadWarehousePortal();
    }
  }

  // ============================================================================
  // PORTAL A: CUSTOMER PORTAL
  // ============================================================================

  function renderNotifBellHtml(isDark) {
    const unread = Number(state.unreadNotifications || 0);
    const items = state.notifications || [];
    return `
      <div class="notif-wrap ${isDark ? 'is-dark' : ''}">
        <button type="button" class="notif-bell-btn" id="btn-notif-bell" aria-label="Notifications" title="Notifications">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>
          ${unread > 0 ? `<span class="notif-badge">${unread > 9 ? '9+' : unread}</span>` : ''}
        </button>
        <div class="notif-dropdown" id="notif-dropdown" ${state.notifDropdownOpen ? '' : 'hidden'}>
          <div class="notif-drop-head">
            <strong>Notifications ${unread > 0 ? `(${unread} new)` : ''}</strong>
            ${unread > 0 ? `<button type="button" class="notif-mark-all" id="btn-notif-read-all">Mark all read</button>` : ''}
          </div>
          <div class="notif-drop-list">
            ${
              items.length === 0
                ? `<div class="notif-empty">No notifications yet.</div>`
                : items
                    .slice(0, 12)
                    .map(
                      (n) => `
                  <button type="button" class="notif-item ${n.isRead ? 'is-read' : 'is-unread'}" data-notif-id="${esc(n.id)}" data-notif-tab="${esc(n.targetTab || '')}">
                    <div class="notif-item-top">
                      <span class="notif-dot ${n.category === 'SUCCESS' ? 'tone-ok' : n.category === 'WARN' ? 'tone-warn' : 'tone-info'}"></span>
                      <strong>${esc(n.title)}</strong>
                    </div>
                    <p>${esc(n.message)}</p>
                  </button>
                `
                    )
                    .join('')
            }
          </div>
        </div>
      </div>
    `;
  }

  function bindNotifBell(scopeEl) {
    const bell = scopeEl.getElementById ? scopeEl.getElementById('btn-notif-bell') : document.getElementById('btn-notif-bell');
    const dd = scopeEl.getElementById ? scopeEl.getElementById('notif-dropdown') : document.getElementById('notif-dropdown');
    if (!bell || !dd) return;
    bell.addEventListener('click', (e) => {
      e.stopPropagation();
      state.notifDropdownOpen = !state.notifDropdownOpen;
      dd.hidden = !state.notifDropdownOpen;
    });
    document.getElementById('btn-notif-read-all')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const res = await Api.markAllNotificationsRead();
        state.notifications = res.notifications || [];
        state.unreadNotifications = res.unreadCount || 0;
        updateShellChrome();
      } catch {
        // handled
      }
    });
    dd.querySelectorAll('[data-notif-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nid = btn.dataset.notifId;
        const tab = btn.dataset.notifTab;
        state.notifDropdownOpen = false;
        try {
          const res = await Api.markNotificationRead(nid);
          state.notifications = res.notifications || [];
          state.unreadNotifications = res.unreadCount || 0;
        } catch {
          // ignore
        }
        if (state.user?.role === 'CUSTOMER' && tab) {
          state.customerTab = tab;
          updateShellChrome();
          renderCustomerPortal();
        } else if ((state.user?.role === 'SUPPORT_AGENT' || state.user?.role === 'ADMIN') && tab === 'queue') {
          await applyAdminFilter('PENDING_REVIEW');
        } else {
          updateShellChrome();
        }
      });
    });
  }

  async function loadCustomerPortal() {
    try {
      const [products, orders, rmas, walletRes, addresses, notifRes] = await Promise.all([
        Api.getShopProducts(),
        Api.getCustomerOrders(),
        Api.getCustomerRmas(),
        Api.getCustomerWallet().catch(() => ({ storeCreditBalance: state.user?.storeCreditBalance ?? 0 })),
        Api.getCustomerAddresses().catch(() => []),
        Api.getNotifications().catch(() => ({ unreadCount: 0, notifications: [] })),
      ]);
      state.shopProducts = Array.isArray(products) ? products : [];
      state.customerOrders = Array.isArray(orders) ? orders : [];
      state.customerRmas = Array.isArray(rmas) ? rmas : [];
      state.customerAddresses = Array.isArray(addresses) ? addresses : [];
      state.notifications = Array.isArray(notifRes?.notifications) ? notifRes.notifications : [];
      state.unreadNotifications = Number(notifRes?.unreadCount || 0);
      state.walletBalance = Number(walletRes?.storeCreditBalance ?? 0);
      state.walletTransactions = Array.isArray(walletRes?.transactions) ? walletRes.transactions : [];
      if (state.user) state.user.storeCreditBalance = state.walletBalance;
      updateShellChrome();
      renderCustomerPortal();
    } catch {
      document.getElementById('portal-root').innerHTML = `
        <div class="empty-state">
          <h3>Unable to load orders</h3>
          <p>Check your connection or select another workspace from the sidebar.</p>
        </div>
      `;
    }
  }

  function buildFiveStageStepper(status) {
    const isRejected = status === 'REJECTED';
    const stages = [
      { label: 'Requested', sub: 'Submitted' },
      { label: isRejected ? 'Rejected' : 'Approved', sub: isRejected ? 'Closed' : status === 'AI_AUTO_APPROVED' ? 'AI Auto' : 'Authorized' },
      { label: 'In Transit', sub: 'Carrier scan' },
      { label: 'Inspected', sub: 'Dock QA' },
      { label: 'Resolved', sub: 'Completed' },
    ];

    let activeIdx = 0;
    if (status === 'REQUESTED' || status === 'PENDING_REVIEW') activeIdx = 0;
    else if (status === 'AI_AUTO_APPROVED' || status === 'APPROVED' || status === 'REJECTED') activeIdx = 1;
    else if (status === 'IN_TRANSIT') activeIdx = 2;
    else if (status === 'RECEIVED' || status === 'INSPECTED') activeIdx = 3;
    else if (status === 'RESOLVED') activeIdx = 4;

    return `
      <div class="stepper" role="list" aria-label="Return Lifecycle Progress">
        ${stages
          .map((st, idx) => {
            let cls = '';
            if (isRejected && idx === 1) cls = 'rejected';
            else if (isRejected && idx > 1) cls = '';
            else if (idx < activeIdx || (status === 'RESOLVED' && idx === 4)) cls = 'completed';
            else if (idx === activeIdx) cls = 'current';
            return `
              <div class="step-node ${cls}" role="listitem">
                <div class="step-rail" aria-hidden="true"></div>
                <span class="step-label">${esc(st.label)}</span>
                <span class="step-sub">${esc(st.sub)}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function closeCheckoutModal() {
    const backdrop = document.getElementById('checkout-modal-backdrop');
    if (backdrop) backdrop.hidden = true;
  }

  function openCheckoutModal(items) {
    const backdrop = document.getElementById('checkout-modal-backdrop');
    const body = document.getElementById('checkout-modal-body');
    if (!backdrop || !body) return;

    const products = state.shopProducts || [];
    const resolvedItems = items.map((reqItem) => {
      const prod = products.find((p) => p.id === reqItem.productId);
      const variants = prod && Array.isArray(prod.variants) ? prod.variants : [];
      const variant = (reqItem.variantId && variants.find((v) => v.id === reqItem.variantId)) || variants[0] || null;
      const unitPrice = variant ? Number(variant.price) : Number(prod?.price || 0);
      const mrp = variant?.mrp || prod?.mrp || unitPrice;
      const imageUrl = (variant && variant.images && variant.images[0]) || prod?.referenceImageUrl || null;
      return {
        ...reqItem,
        prod,
        variant,
        unitPrice,
        mrp: Number(mrp),
        imageUrl,
        qty: Math.max(1, Number(reqItem.quantity || 1)),
      };
    }).filter((x) => Boolean(x.prod));

    if (resolvedItems.length === 0) return;

    const savedAddresses = (state.customerAddresses && state.customerAddresses.length > 0)
      ? state.customerAddresses.map((a) => ({
          id: a.id,
          label: a.isDefault ? `${a.label} · Default` : a.label,
          text: `${a.recipientName}, ${a.addressLine}, ${a.city}, ${a.stateName} ${a.pincode} · ${a.phone}`,
        }))
      : [
          { id: 'home', label: 'Home', text: `${state.user?.fullName || 'Customer'}, Flat 208, Whitefield Main Rd, Bengaluru 560066 · +91 98450 11223` },
        ];
    let selectedAddrId = savedAddresses[0].id;
    let customAddress = '';
    let paymentMethod = 'EMI';
    let selectedBank = 'HDFC Bank';
    let selectedTenure = 6;
    let upiId = '';
    let applyWallet = Boolean(state.applyStoreCredit && Number(state.walletBalance || 0) > 0);
    let promoInput = '';
    let appliedPromo = null; // { code, discount, label }

    const emiPlans = [
      { months: 3, apr: 0, tag: 'No-Cost EMI' },
      { months: 6, apr: 0, tag: 'No-Cost EMI' },
      { months: 9, apr: 13, tag: '13% p.a.' },
      { months: 12, apr: 14, tag: '14% p.a.' },
    ];

    function calcEmiMonthly(principal, months, apr) {
      if (principal <= 0) return { monthly: 0, interest: 0, total: 0 };
      if (apr === 0) {
        const m = Math.round(principal / months);
        return { monthly: m, interest: 0, total: principal };
      }
      const r = apr / 12 / 100;
      const factor = Math.pow(1 + r, months);
      const emi = (principal * r * factor) / (factor - 1);
      const total = Math.round(emi * months);
      return { monthly: Math.round(emi), interest: Math.max(0, total - Math.round(principal)), total };
    }

    function renderCheckout() {
      const totalQty = resolvedItems.reduce((s, i) => s + i.qty, 0);
      const subtotal = resolvedItems.reduce((s, i) => s + i.unitPrice * i.qty, 0);
      const mrpTotal = resolvedItems.reduce((s, i) => s + Math.max(i.mrp, i.unitPrice) * i.qty, 0);
      const savings = Math.max(0, mrpTotal - subtotal);
      const promoDiscount = appliedPromo ? Math.min(subtotal, Number(appliedPromo.discount || 0)) : 0;
      const afterPromo = Math.max(0, subtotal - promoDiscount);
      const walletAvail = Number(state.walletBalance || 0);
      const walletUsed = applyWallet && walletAvail > 0 ? Math.min(walletAvail, afterPromo) : 0;
      const netPayable = Math.max(0, afterPromo - walletUsed);
      const chosenPlan = emiPlans.find((p) => p.months === selectedTenure) || emiPlans[1];
      const emiCalc = calcEmiMonthly(netPayable, chosenPlan.months, chosenPlan.apr);

      body.innerHTML = `
        <div class="checkout-grid">
          <div class="checkout-left">
            <!-- 1. Delivery Address -->
            <section class="checkout-step-card">
              <div class="checkout-step-head">
                <span class="checkout-step-num">1</span>
                <strong>Delivery Address</strong>
              </div>
              <div class="checkout-addr-list">
                ${savedAddresses
                  .map(
                    (a) => `
                  <label class="checkout-radio-card ${selectedAddrId === a.id ? 'active' : ''}">
                    <input type="radio" name="ck-addr" value="${a.id}" ${selectedAddrId === a.id ? 'checked' : ''} />
                    <div>
                      <span class="badge badge-muted">${esc(a.label)}</span>
                      <div class="checkout-radio-sub">${esc(a.text)}</div>
                    </div>
                  </label>
                `
                  )
                  .join('')}
                <label class="checkout-radio-card ${selectedAddrId === 'custom' ? 'active' : ''}">
                  <input type="radio" name="ck-addr" value="custom" ${selectedAddrId === 'custom' ? 'checked' : ''} />
                  <div style="flex:1;">
                    <strong>Use another delivery address</strong>
                    ${
                      selectedAddrId === 'custom'
                        ? `<input type="text" id="ck-custom-addr" class="checkout-input" placeholder="House no, Street, City, Pincode..." value="${esc(customAddress)}" style="margin-top:6px;" />`
                        : ''
                    }
                  </div>
                </label>
              </div>
            </section>

            <!-- 2. Payment Method & EMI -->
            <section class="checkout-step-card">
              <div class="checkout-step-head">
                <span class="checkout-step-num">2</span>
                <strong>Payment Method &amp; EMI Options</strong>
              </div>

              ${
                walletAvail > 0
                  ? `
                <label class="cart-wallet-box" style="margin-top:0;margin-bottom:10px;">
                  <input type="checkbox" id="ck-use-wallet" ${applyWallet ? 'checked' : ''} />
                  <div>
                    <strong>Pay with IntelliReturn Wallet (${formatMoney(walletAvail)} available)</strong>
                    <div class="section-caption">Instantly deducts ${formatMoney(walletUsed)} from your total</div>
                  </div>
                </label>
              `
                  : ''
              }

              <div class="checkout-pay-list">
                <label class="checkout-radio-card ${paymentMethod === 'EMI' ? 'active' : ''}">
                  <input type="radio" name="ck-pay" value="EMI" ${paymentMethod === 'EMI' ? 'checked' : ''} />
                  <div style="flex:1;">
                    <div class="checkout-pay-title">
                      <strong>EMI (Easy Installments)</strong>
                      <span class="badge badge-success">No-Cost EMI Available</span>
                    </div>
                    <div class="checkout-radio-sub">From ${formatWholeMoney(calcEmiMonthly(netPayable, 12, 14).monthly)}/mo · Instant approval on major cards</div>
                    ${
                      paymentMethod === 'EMI'
                        ? `
                      <div class="checkout-emi-box">
                        <div class="checkout-emi-bank-row">
                          <label for="ck-emi-bank" class="section-caption">Select Bank:</label>
                          <select id="ck-emi-bank" class="ecom-sort-select">
                            ${['HDFC Bank', 'ICICI Bank', 'SBI Card', 'Axis Bank', 'Kotak Mahindra'].map((b) => `<option value="${b}" ${selectedBank === b ? 'selected' : ''}>${b}</option>`).join('')}
                          </select>
                        </div>
                        <div class="checkout-emi-plans">
                          ${emiPlans
                            .map((pl) => {
                              const calc = calcEmiMonthly(netPayable, pl.months, pl.apr);
                              return `
                                <button type="button" class="emi-plan-btn ${selectedTenure === pl.months ? 'active' : ''}" data-emi-months="${pl.months}">
                                  <div class="emi-plan-top">
                                    <strong>${pl.months} Months</strong>
                                    <span class="emi-tag ${pl.apr === 0 ? 'is-nocost' : ''}">${pl.tag}</span>
                                  </div>
                                  <div class="emi-plan-amt mono">${formatWholeMoney(calc.monthly)}/mo</div>
                                  <div class="emi-plan-int">${calc.interest === 0 ? '₹0 interest' : `+${formatWholeMoney(calc.interest)} interest`}</div>
                                </button>
                              `;
                            })
                            .join('')}
                        </div>
                      </div>
                    `
                        : ''
                    }
                  </div>
                </label>

                <label class="checkout-radio-card ${paymentMethod === 'UPI' ? 'active' : ''}">
                  <input type="radio" name="ck-pay" value="UPI" ${paymentMethod === 'UPI' ? 'checked' : ''} />
                  <div style="flex:1;">
                    <div class="checkout-pay-title">
                      <strong>UPI (Google Pay · PhonePe · Paytm)</strong>
                      <span class="badge badge-muted">Instant</span>
                    </div>
                    ${
                      paymentMethod === 'UPI'
                        ? `<input type="text" id="ck-upi-id" class="checkout-input" placeholder="yourname@okaxis" value="${esc(upiId)}" style="margin-top:6px;" />`
                        : `<div class="checkout-radio-sub">Pay directly from your bank app</div>`
                    }
                  </div>
                </label>

                <label class="checkout-radio-card ${paymentMethod === 'CARD' ? 'active' : ''}">
                  <input type="radio" name="ck-pay" value="CARD" ${paymentMethod === 'CARD' ? 'checked' : ''} />
                  <div>
                    <strong>Credit / Debit / ATM Card</strong>
                    <div class="checkout-radio-sub">Visa · Mastercard · RuPay (256-bit secured)</div>
                  </div>
                </label>

                <label class="checkout-radio-card ${paymentMethod === 'COD' ? 'active' : ''}">
                  <input type="radio" name="ck-pay" value="COD" ${paymentMethod === 'COD' ? 'checked' : ''} />
                  <div>
                    <strong>Cash on Delivery / Pay at Doorstep</strong>
                    <div class="checkout-radio-sub">Pay via cash or UPI QR when courier arrives</div>
                  </div>
                </label>
              </div>
            </section>

            <!-- 3. Items Review -->
            <section class="checkout-step-card">
              <div class="checkout-step-head">
                <span class="checkout-step-num">3</span>
                <strong>Review Items &amp; Delivery (${totalQty} item${totalQty > 1 ? 's' : ''})</strong>
                <span class="badge badge-success" style="margin-left:auto;">FREE Delivery Tomorrow</span>
              </div>
              <div class="checkout-items-mini">
                ${resolvedItems
                  .map(
                    (it) => `
                  <div class="checkout-mini-row">
                    <div class="cart-item-thumb">${renderResilientImg(it.imageUrl, it.prod.name, it.prod.sku)}</div>
                    <div style="flex:1;min-width:0;">
                      <div class="cart-item-title">${esc(it.prod.name)}</div>
                      ${it.variant ? `<div class="cart-item-var">${esc(it.variant.name)} · ${esc(it.variant.storage)}</div>` : ''}
                      <div class="cart-item-price mono">Qty ${it.qty} × ${formatWholeMoney(it.unitPrice)} = <strong>${formatWholeMoney(it.unitPrice * it.qty)}</strong></div>
                    </div>
                  </div>
                `
                  )
                  .join('')}
              </div>
            </section>
          </div>

          <!-- Right Summary Card -->
          <aside class="checkout-right">
            <div class="checkout-summary-card">
              <h3 class="checkout-summary-title">Order Price Details</h3>
              <div class="checkout-promo-box">
                <div class="checkout-promo-row">
                  <input type="text" id="ck-promo-input" class="checkout-input" placeholder="Promo code (INTELLI10, FIRST500)" value="${esc(promoInput)}" />
                  <button type="button" class="btn btn-secondary btn-sm" id="ck-apply-promo">Apply</button>
                </div>
                <div class="checkout-promo-chips">
                  ${['INTELLI10', 'FIRST500', 'SAVE1000', 'HDFC10']
                    .map((c) => `<button type="button" class="promo-chip ${appliedPromo?.code === c ? 'active' : ''}" data-promo-chip="${c}">${c}</button>`)
                    .join('')}
                </div>
                ${appliedPromo ? `<div class="checkout-promo-applied">Applied <strong>${esc(appliedPromo.code)}</strong>: ${esc(appliedPromo.label)} <button type="button" class="link-btn" id="ck-remove-promo" style="color:#B91C1C;">Remove</button></div>` : ''}
              </div>
              <div class="cart-sum-row"><span>Price (${totalQty} item${totalQty > 1 ? 's' : ''})</span><span class="mono">${formatWholeMoney(mrpTotal)}</span></div>
              ${savings > 0 ? `<div class="cart-sum-row is-credit"><span>Store Discount</span><span class="mono">−${formatWholeMoney(savings)}</span></div>` : ''}
              ${promoDiscount > 0 ? `<div class="cart-sum-row is-credit"><span>Promo (${esc(appliedPromo.code)})</span><span class="mono">−${formatMoney(promoDiscount)}</span></div>` : ''}
              <div class="cart-sum-row"><span>Delivery Charges</span><span class="is-credit">FREE</span></div>
              ${walletUsed > 0 ? `<div class="cart-sum-row is-credit"><span>IntelliReturn Wallet</span><span class="mono">−${formatMoney(walletUsed)}</span></div>` : ''}
              <div class="cart-sum-row is-total"><span>Total Payable</span><span class="mono">${formatMoney(netPayable)}</span></div>
              ${
                paymentMethod === 'EMI' && netPayable > 0
                  ? `<div class="checkout-emi-note">Paying via <strong>${chosenPlan.months}M ${chosenPlan.tag}</strong> (${esc(selectedBank)}): <strong class="mono">${formatWholeMoney(emiCalc.monthly)}/mo</strong></div>`
                  : ''
              }
              <button type="button" class="btn-ecom-buy" id="ck-confirm-pay" style="width:100%;margin-top:12px;padding:12px 16px;font-size:14px;">
                ${netPayable === 0 ? 'Place Order (Paid via Wallet)' : paymentMethod === 'EMI' ? `Pay ${formatWholeMoney(emiCalc.monthly)}/mo & Place Order` : `Place Your Order (${formatMoney(netPayable)})`}
              </button>
              <div class="checkout-safe-note">100% Safe &amp; Protected · 15–30 Day AI Return &amp; Variant Exchange</div>
            </div>
          </aside>
        </div>
      `;

      body.querySelectorAll('input[name="ck-addr"]').forEach((r) => {
        r.addEventListener('change', () => {
          selectedAddrId = r.value;
          renderCheckout();
        });
      });
      document.getElementById('ck-custom-addr')?.addEventListener('input', (e) => {
        customAddress = e.target.value;
      });
      document.getElementById('ck-use-wallet')?.addEventListener('change', (e) => {
        applyWallet = Boolean(e.target.checked);
        renderCheckout();
      });
      body.querySelectorAll('input[name="ck-pay"]').forEach((r) => {
        r.addEventListener('change', () => {
          paymentMethod = r.value;
          renderCheckout();
        });
      });
      document.getElementById('ck-emi-bank')?.addEventListener('change', (e) => {
        selectedBank = e.target.value;
        renderCheckout();
      });
      body.querySelectorAll('[data-emi-months]').forEach((b) => {
        b.addEventListener('click', () => {
          selectedTenure = Number(b.dataset.emiMonths || 6);
          renderCheckout();
        });
      });
      document.getElementById('ck-upi-id')?.addEventListener('input', (e) => {
        upiId = e.target.value;
      });
      document.getElementById('ck-promo-input')?.addEventListener('input', (e) => {
        promoInput = e.target.value;
      });
      const tryApplyPromo = async (codeToTry) => {
        const clean = String(codeToTry || '').trim().toUpperCase();
        if (!clean) return;
        promoInput = clean;
        try {
          const res = await Api.validatePromoCode(clean, subtotal);
          appliedPromo = { code: res.code, discount: res.discount, label: res.label };
          showToast(`Promo ${res.code} applied (−${formatMoney(res.discount)})!`, 'success');
          renderCheckout();
        } catch {
          // handled by api.js
        }
      };
      document.getElementById('ck-apply-promo')?.addEventListener('click', () => tryApplyPromo(promoInput));
      body.querySelectorAll('[data-promo-chip]').forEach((b) => {
        b.addEventListener('click', () => tryApplyPromo(b.dataset.promoChip));
      });
      document.getElementById('ck-remove-promo')?.addEventListener('click', () => {
        appliedPromo = null;
        promoInput = '';
        renderCheckout();
      });

      document.getElementById('ck-confirm-pay')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Processing Payment...';

        const chosenAddr =
          selectedAddrId === 'custom'
            ? (customAddress.trim() || savedAddresses[0].text)
            : (savedAddresses.find((a) => a.id === selectedAddrId)?.text || savedAddresses[0].text);

        const payLabel =
          netPayable === 0
            ? 'IntelliReturn Wallet'
            : paymentMethod === 'EMI'
              ? `${selectedBank} EMI (${chosenPlan.months}M ${chosenPlan.tag})`
              : paymentMethod === 'UPI'
                ? `UPI (${upiId.trim() || 'Instant Pay'})`
                : paymentMethod === 'CARD'
                  ? 'Credit / Debit Card'
                  : 'Cash on Delivery (COD)';

        const emiStr =
          netPayable > 0 && paymentMethod === 'EMI'
            ? `${chosenPlan.months}M ${chosenPlan.tag} · ${formatWholeMoney(emiCalc.monthly)}/mo · ${selectedBank}`
            : null;

        try {
          const order = await Api.placeCustomerOrder(
            resolvedItems.map((i) => ({ productId: i.productId, variantId: i.variantId, quantity: i.qty })),
            {
              applyStoreCredit: applyWallet,
              promoCode: appliedPromo ? appliedPromo.code : null,
              paymentMethod: payLabel,
              emiPlan: emiStr,
              deliveryAddress: chosenAddr,
            }
          );
          state.cart = {};
          state.pendingOrderItems = null;
          if (typeof order.remainingStoreCredit === 'number') {
            state.walletBalance = Number(order.remainingStoreCredit);
            state.user.storeCreditBalance = state.walletBalance;
          }
          closeCheckoutModal();
          showToast(`Order ${order.orderNumber} confirmed via ${payLabel}!`, 'success');
          state.customerTab = 'orders';
          await loadCustomerPortal();
        } catch {
          btn.disabled = false;
          renderCheckout();
        }
      });
    }

    renderCheckout();
    backdrop.hidden = false;
  }

  async function checkoutCartItems(items, applyStoreCreditOverride) {
    if (typeof applyStoreCreditOverride === 'boolean') {
      state.applyStoreCredit = applyStoreCreditOverride;
    }
    if (!state.user) {
      state.pendingOrderItems = items;
      showToast('Sign in with your @gmail.com account to complete your purchase.', 'info');
      openAuthModal();
      renderShopHome(document.getElementById('portal-root'));
      return false;
    }
    if (state.user.role !== 'CUSTOMER') {
      showToast('Switch to a @gmail.com Customer account to place orders.', 'warning');
      return false;
    }
    openCheckoutModal(items);
    return true;
  }

  function getActiveVariant(product) {
    const variants = Array.isArray(product?.variants) ? product.variants : [];
    if (variants.length === 0) return null;
    const chosenId = state.selectedVariants[product.id];
    return variants.find((v) => v.id === chosenId) || variants[0];
  }

  let pdpRequestSeq = 0;

  function openProductDetail(productId) {
    const products = state.shopProducts || [];
    const prod = products.find((p) => p.id === productId);
    if (!prod) return;

    const myReqSeq = ++pdpRequestSeq;
    state.recentlyViewed = [productId, ...(state.recentlyViewed || []).filter((id) => id !== productId)].slice(0, 4);
    saveUserScopedPreference('ir_recent', state.recentlyViewed);

    const backdrop = document.getElementById('product-detail-backdrop');
    const titleEl = document.getElementById('pdp-title');
    const skuEl = document.getElementById('pdp-sku');
    const bodyEl = document.getElementById('pdp-body');
    if (!backdrop || !bodyEl) return;

    let activeVariant = getActiveVariant(prod);
    let activeImgIdx = 0;
    let pdpPincode = '560066';
    let pdpPinStatus = 'Delivery by Tomorrow, 10 PM · FREE Express · Cash on Delivery available';
    let reviewState = { loading: true, error: false, averageRating: 0, totalReviews: 0, reviews: [] };

    Api.getProductReviews(prod.id)
      .then((res) => {
        if (myReqSeq !== pdpRequestSeq || backdrop.hidden) return;
        reviewState = {
          loading: false,
          error: false,
          averageRating: Number(res?.averageRating || 0),
          totalReviews: Number(res?.totalReviews || 0),
          reviews: Array.isArray(res?.reviews) ? res.reviews : [],
        };
        renderPdp();
      })
      .catch(() => {
        if (myReqSeq !== pdpRequestSeq || backdrop.hidden) return;
        reviewState.loading = false;
        reviewState.error = true;
        renderPdp();
      });

    function renderPdp() {
      const variants = Array.isArray(prod.variants) ? prod.variants : [];
      const imgs = (activeVariant && activeVariant.images && activeVariant.images.length > 0)
        ? activeVariant.images
        : (prod.referenceImageUrl ? [prod.referenceImageUrl] : []);
      if (activeImgIdx >= imgs.length) activeImgIdx = 0;

      const unitPrice = activeVariant ? activeVariant.price : prod.price;
      const stock = activeVariant ? activeVariant.stock : prod.sellableStock;
      const outOfStock = stock <= 0;
      const mrp = prod.mrp && prod.mrp > unitPrice ? prod.mrp : null;
      const discountPct = mrp ? Math.round(((mrp - unitPrice) / mrp) * 100) : 0;

      skuEl.textContent = `${prod.brand ? `${prod.brand} · ` : ''}${prod.sku} · ${prod.category}`;
      titleEl.textContent = prod.name;

      const thumbsHtml = imgs
        .map(
          (src, idx) => `
          <button type="button" class="pdp-thumb ${idx === activeImgIdx ? 'active' : ''}" data-pdp-img="${idx}" aria-label="View image ${idx + 1}">
            ${renderResilientImg(src, `${prod.name} view ${idx + 1}`, prod.sku)}
          </button>
        `
        )
        .join('');

      const variantsHtml = variants.length > 0
        ? `
          <div class="pdp-section">
            <div class="pdp-label">Variant: <strong>${esc(activeVariant.name)} · ${esc(activeVariant.storage)}</strong></div>
            <div class="pdp-variant-list">
              ${variants
                .map(
                  (v) => `
                <button type="button" class="pdp-variant-btn ${activeVariant && v.id === activeVariant.id ? 'active' : ''}" data-pdp-var="${esc(v.id)}">
                  <span class="swatch-dot" style="background:${esc(v.colorHex)};"></span>
                  <span>${esc(v.name)} (${esc(v.storage)})</span>
                </button>
              `
                )
                .join('')}
            </div>
          </div>
        `
        : '';

      const specsHtml = Array.isArray(prod.specs) && prod.specs.length > 0
        ? `
          <div class="pdp-section">
            <div class="pdp-label">Key Specifications</div>
            <div class="pdp-specs">
              ${prod.specs
                .map(
                  (s) => `
                <div class="pdp-spec-row">
                  <span class="pdp-spec-key">${esc(s.label)}</span>
                  <span class="pdp-spec-val">${esc(s.value)}</span>
                </div>
              `
                )
                .join('')}
            </div>
          </div>
        `
        : '';

      bodyEl.innerHTML = `
        <div class="pdp-gallery">
          <div class="pdp-main-img">
            ${renderResilientImg(imgs[activeImgIdx] || prod.referenceImageUrl, prod.name, prod.sku)}
          </div>
          ${imgs.length > 1 ? `<div class="pdp-thumbs">${thumbsHtml}</div>` : ''}
        </div>
        <div class="pdp-info">
          <div class="pdp-price-block">
            <span class="shop-price" style="font-size:24px;">${formatMoney(unitPrice)}</span>
            ${mrp ? `<span class="shop-mrp">${formatMoney(mrp)}</span>` : ''}
            ${discountPct > 0 ? `<span class="badge badge-success">${discountPct}% OFF</span>` : ''}
          </div>
          <div class="pdp-badges">
            ${
              prod.isReturnable
                ? `<span class="badge badge-success">${prod.returnWindowDays}-Day Return &amp; Variant Exchange</span>`
                : `<span class="badge badge-muted">Non-Returnable Hygiene SKU</span>`
            }
            <span class="mono" style="font-size:11.5px;color:${outOfStock ? 'var(--sem-crimson)' : '#047857'};">
              ${outOfStock ? 'Out of stock' : `${stock} units ready to ship`}
            </span>
          </div>
          ${prod.description ? `<p class="pdp-desc">${esc(prod.description)}</p>` : ''}

          <!-- Bank & Coupon Offers -->
          <div class="pdp-offers-box">
            <div class="pdp-label">Available Bank &amp; Promo Offers</div>
            <div class="pdp-offer-item"><span class="badge badge-success">Code INTELLI10</span> 10% Instant Discount up to ₹2,500 at checkout</div>
            <div class="pdp-offer-item"><span class="badge badge-success">Code HDFC10</span> 10% Instant Off with HDFC Bank Cards &amp; EMI</div>
            <div class="pdp-offer-item"><span class="badge badge-muted">No-Cost EMI</span> Starting ${formatWholeMoney(Math.round(unitPrice / 6))}/mo (6 Months)</div>
          </div>

          <!-- Pincode Serviceability Checker -->
          <div class="pdp-pincode-box">
            <div class="pdp-label">Check Delivery &amp; COD Serviceability</div>
            <div class="pdp-pin-row">
              <input type="text" id="pdp-pin-input" class="checkout-input" maxlength="6" placeholder="Enter 6-digit pincode" value="${esc(pdpPincode)}" />
              <button type="button" class="btn btn-secondary btn-sm" id="pdp-pin-check">Check</button>
            </div>
            <div class="pdp-pin-msg">${esc(pdpPinStatus)}</div>
          </div>

          ${variantsHtml}
          ${specsHtml}
          <div class="pdp-buy-row">
            <select id="pdp-qty" class="pdp-qty-select" aria-label="Quantity" ${outOfStock ? 'disabled' : ''}>
              ${(outOfStock ? [0] : Array.from({ length: Math.min(3, Math.max(1, stock)) }, (_, i) => i + 1)).map((n) => `<option value="${n}">${n === 0 ? 'Out of stock' : `Qty: ${n}`}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-secondary" id="pdp-add-bag" ${outOfStock ? 'disabled' : ''}>Add to Bag</button>
            <button type="button" class="btn btn-primary" id="pdp-buy-now" ${outOfStock ? 'disabled' : ''}>Buy Now</button>
          </div>

          <!-- Verified Customer Reviews -->
          <div class="pdp-reviews-box">
            <div class="pdp-reviews-head">
              <div class="pdp-label" style="margin:0;">Customer Reviews (${reviewState.totalReviews})</div>
              ${reviewState.totalReviews > 0 ? `<span class="ecom-rating-pill">${reviewState.averageRating} ★</span>` : ''}
            </div>
            ${
              reviewState.loading
                ? `<div class="section-caption">Loading reviews...</div>`
                : reviewState.error
                  ? `<div class="section-caption">Unable to load reviews right now.</div>`
                  : reviewState.reviews.length === 0
                    ? `<div class="section-caption">No reviews yet. Be the first verified buyer to review this item!</div>`
                  : `<div class="pdp-reviews-list">
                      ${reviewState.reviews
                        .slice(0, 4)
                        .map(
                          (rv) => `
                        <div class="pdp-review-card">
                          <div class="pdp-rev-top">
                            <span class="ecom-rating-pill">${rv.rating} ★</span>
                            <strong>${esc(rv.title)}</strong>
                            ${rv.verifiedPurchase ? `<span class="badge badge-success">Verified Buyer</span>` : ''}
                          </div>
                          <p class="pdp-rev-body">${esc(rv.comment)}</p>
                          <div class="section-caption">${esc(rv.customerName)} · ${formatDateOnly(rv.createdAt)}</div>
                        </div>
                      `
                        )
                        .join('')}
                    </div>`
            }
            ${
              state.user && state.user.role === 'CUSTOMER'
                ? `
              <form id="pdp-review-form" class="pdp-review-form">
                <div class="pdp-rev-form-row">
                  <select id="pdp-rev-rating" class="ecom-sort-select" aria-label="Rating">
                    <option value="5">5 ★ Excellent</option>
                    <option value="4">4 ★ Very Good</option>
                    <option value="3">3 ★ Good</option>
                    <option value="2">2 ★ Fair</option>
                    <option value="1">1 ★ Poor</option>
                  </select>
                  <input type="text" id="pdp-rev-title" class="checkout-input" placeholder="Review headline..." required />
                </div>
                <div class="pdp-rev-form-row">
                  <input type="text" id="pdp-rev-comment" class="checkout-input" placeholder="Share your experience with this product..." required />
                  <button type="submit" class="btn btn-primary btn-sm">Post</button>
                </div>
              </form>
            `
                : `<div class="section-caption" style="margin-top:6px;">Sign in with a <code class="mono">@gmail.com</code> account to write a verified review.</div>`
            }
          </div>
        </div>
      `;

      bodyEl.querySelectorAll('[data-pdp-img]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeImgIdx = Number(btn.dataset.pdpImg || 0);
          renderPdp();
        });
      });

      bodyEl.querySelectorAll('[data-pdp-var]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const vid = btn.dataset.pdpVar;
          state.selectedVariants[prod.id] = vid;
          activeVariant = variants.find((v) => v.id === vid) || activeVariant;
          activeImgIdx = 0;
          renderPdp();
          if (state.customerTab === 'shop' || !state.user) {
            renderShopHome(document.getElementById('portal-root'));
          }
        });
      });

      document.getElementById('pdp-add-bag')?.addEventListener('click', () => {
        const qty = Math.max(1, Number(document.getElementById('pdp-qty')?.value || 1));
        const key = activeVariant ? `${prod.id}::${activeVariant.id}` : prod.id;
        state.cart[key] = (state.cart[key] || 0) + qty;
        showToast(`Added ${prod.name}${activeVariant ? ` (${activeVariant.name})` : ''} to bag.`, 'success');
        closeProductDetail();
        renderStoreNavbar();
        renderShopHome(document.getElementById('portal-root'));
      });

      document.getElementById('pdp-buy-now')?.addEventListener('click', async () => {
        const qty = Math.max(1, Number(document.getElementById('pdp-qty')?.value || 1));
        closeProductDetail();
        await checkoutCartItems([
          { productId: prod.id, variantId: activeVariant ? activeVariant.id : undefined, quantity: qty },
        ]);
      });

      document.getElementById('pdp-pin-check')?.addEventListener('click', () => {
        const raw = String(document.getElementById('pdp-pin-input')?.value || '').trim();
        if (!/^\d{6}$/.test(raw)) {
          showToast('Enter a valid 6-digit Indian pincode.', 'warning');
          return;
        }
        pdpPincode = raw;
        state.guestDeliverLoc = raw;
        try { localStorage.setItem('ir_deliver_loc', raw); } catch {}
        renderStoreNavbar();
        const metro = raw.startsWith('56') || raw.startsWith('40') || raw.startsWith('11') || raw.startsWith('60') || raw.startsWith('50');
        pdpPinStatus = metro
          ? `Delivery by Tomorrow, 10 PM to ${raw} · FREE Express · Cash on Delivery available`
          : `Delivery in 2–3 days to ${raw} · FREE Standard Shipping · Prepaid & COD available`;
        renderPdp();
      });

      document.getElementById('pdp-review-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const form = ev.currentTarget;
        const submitBtn = form.querySelector('button[type="submit"]');
        const rating = Number(document.getElementById('pdp-rev-rating')?.value || 5);
        const title = String(document.getElementById('pdp-rev-title')?.value || '').trim();
        const comment = String(document.getElementById('pdp-rev-comment')?.value || '').trim();
        if (!title || !comment) return;
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Posting...';
        }
        try {
          const created = await Api.postProductReview(prod.id, { rating, title, comment });
          reviewState.reviews = [created, ...(reviewState.reviews || [])];
          reviewState.totalReviews = reviewState.reviews.length;
          reviewState.averageRating = Number(
            (reviewState.reviews.reduce((s, r) => s + Number(r.rating || 0), 0) / reviewState.totalReviews).toFixed(2)
          );
          showToast('Review posted!', 'success');
          renderPdp();
        } catch {
          // handled by api.js
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Post';
          }
        }
      });
    }

    renderPdp();
    backdrop.hidden = false;
  }

  function closeProductDetail() {
    const backdrop = document.getElementById('product-detail-backdrop');
    if (backdrop) backdrop.hidden = true;
  }

  function formatWholeMoney(amount) {
    const num = Number(amount || 0);
    const hasCents = Math.abs(num - Math.round(num)) > 0.001;
    return `₹${num.toLocaleString('en-IN', {
      minimumFractionDigits: hasCents ? 2 : 0,
      maximumFractionDigits: hasCents ? 2 : 0,
    })}`;
  }

  function getProductRating(product) {
    const map = {
      'prod-mbp-2026': { stars: '4.9', reviews: '1,420' },
      'prod-zfold8-ultra': { stars: '4.8', reviews: '860' },
      'prod-iphone-16-plus': { stars: '4.8', reviews: '2,310' },
      'prod-iphone-16': { stars: '4.9', reviews: '4,890' },
      'prod-asus-vivo16': { stars: '4.6', reviews: '1,180' },
      'prod-oneplus-15r': { stars: '4.7', reviews: '3,140' },
      'prod-mon-340': { stars: '4.7', reviews: '640' },
      'prod-anc-900': { stars: '4.8', reviews: '1,920' },
      'prod-kb-075': { stars: '4.6', reviews: '730' },
      'prod-dck-210': { stars: '4.5', reviews: '410' },
      'prod-lg-wm9': { stars: '4.8', reviews: '1,290' },
      'prod-ffx-mtb29': { stars: '4.7', reviews: '540' },
      'prod-zra-drs01': { stars: '4.8', reviews: '1,680' },
      'prod-nke-peg41': { stars: '4.7', reviews: '2,150' },
      'prod-dys-tp07': { stars: '4.9', reviews: '780' },
      'prod-apl-aw10': { stars: '4.9', reviews: '3,410' },
    };
    return map[product.id] || { stars: '4.4', reviews: '290' };
  }

  function renderShopProductCard(p) {
    const activeVar = getActiveVariant(p);
    const unitPrice = activeVar ? activeVar.price : p.price;
    const stock = activeVar ? activeVar.stock : p.sellableStock;
    const outOfStock = stock <= 0;
    const cartKey = activeVar ? `${p.id}::${activeVar.id}` : p.id;
    const inBag = state.cart[cartKey] || 0;
    const primaryImg = (activeVar && activeVar.images && activeVar.images[0]) || p.referenceImageUrl;
    const mrp = p.mrp && p.mrp > unitPrice ? p.mrp : null;
    const discountPct = mrp ? Math.round(((mrp - unitPrice) / mrp) * 100) : 0;
    const savings = mrp ? mrp - unitPrice : 0;
    const rating = getProductRating(p);
    const variants = Array.isArray(p.variants) ? p.variants : [];
    const isWished = (state.wishlist || []).includes(p.id);
    const monthlyEmi = unitPrice >= 3000 ? Math.round(unitPrice / 6) : 0;

    const swatchHtml =
      variants.length > 1
        ? `
          <div class="swatch-row" aria-label="Color variants">
            ${variants
              .map(
                (v) => `
              <button
                type="button"
                class="swatch-pill ${activeVar && v.id === activeVar.id ? 'active' : ''}"
                data-pick-variant="${esc(p.id)}::${esc(v.id)}"
                title="${esc(v.name)} (${esc(v.storage)})"
              >
                <span class="swatch-dot" style="background:${esc(v.colorHex)};"></span>
                <span>${esc(v.name)}</span>
              </button>
            `
              )
              .join('')}
          </div>
        `
        : activeVar
          ? `<div class="ecom-variant-sub">${esc(activeVar.name)} · ${esc(activeVar.storage)}</div>`
          : '';

    return `
      <article class="ecom-card">
        <div class="ecom-img-stage" data-open-pdp="${esc(p.id)}" role="button" tabindex="0" aria-label="Inspect ${esc(p.name)}">
          ${discountPct > 0 ? `<span class="ecom-deal-badge">${discountPct}% OFF</span>` : ''}
          <button type="button" class="ecom-wish-btn ${isWished ? 'active' : ''}" data-toggle-wish="${esc(p.id)}" aria-label="Save ${esc(p.name)} to wishlist" title="${isWished ? 'Saved in Wishlist' : 'Save to Wishlist'}">${isWished ? '♥' : '♡'}</button>
          ${
            p.isReturnable
              ? `<span class="ecom-assured-pill">AI Return Protected</span>`
              : `<span class="ecom-assured-pill is-muted">Final Sale</span>`
          }
          ${renderResilientImg(primaryImg, p.name, p.sku)}
        </div>
        <div class="ecom-card-body">
          <div class="ecom-brand-line">
            <span class="ecom-brand">${esc(p.brand || p.category)}</span>
            <span class="ecom-rating">
              <span class="ecom-rating-pill">${rating.stars} ★</span>
              <span class="ecom-reviews">(${rating.reviews})</span>
            </span>
          </div>
          <h3 class="ecom-title" data-open-pdp="${esc(p.id)}">${esc(p.name)}</h3>
          ${swatchHtml}
          <div class="ecom-price-block">
            <div class="ecom-price-row">
              <span class="ecom-price">${formatWholeMoney(unitPrice)}</span>
              ${mrp ? `<span class="ecom-mrp">${formatWholeMoney(mrp)}</span>` : ''}
              ${savings > 0 ? `<span class="ecom-save">Save ${formatWholeMoney(savings)}</span>` : ''}
            </div>
            ${monthlyEmi > 0 ? `<div class="ecom-emi-line">No-Cost EMI from <strong class="mono">${formatWholeMoney(monthlyEmi)}/mo</strong></div>` : ''}
            <div class="ecom-delivery-line">
              ${
                outOfStock
                  ? '<span style="color:var(--sem-crimson);font-weight:600;">Currently out of stock</span>'
                  : `<span>Free delivery · <strong>${stock} left</strong></span>`
              }
              ${p.isReturnable ? ` · <span>${p.returnWindowDays}d exchange</span>` : ''}
            </div>
          </div>
          <div class="ecom-card-actions">
            <button
              type="button"
              class="btn-ecom-cart"
              data-add-cart="${esc(cartKey)}"
              ${outOfStock ? 'disabled' : ''}
            >
              ${inBag > 0 ? `In Cart (${inBag})` : 'Add to Cart'}
            </button>
            <button
              type="button"
              class="btn-ecom-buy"
              data-buy-now="${esc(cartKey)}"
              ${outOfStock ? 'disabled' : ''}
            >
              Buy Now
            </button>
          </div>
        </div>
      </article>
    `;
  }

  function renderWishlistView(root) {
    const products = state.shopProducts || [];
    const wishedIds = state.wishlist || [];
    const wishedProds = wishedIds.map((id) => products.find((p) => p.id === id)).filter(Boolean);

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">My Wishlist (${wishedProds.length})</h1>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="wish-back-shop">← Continue Shopping</button>
      </div>
      ${
        wishedProds.length === 0
          ? `<div class="empty-state"><h3>Your wishlist is empty</h3><p>Click the heart icon on any smartphone, cycle, dress, or appliance to save it for later.</p><button type="button" class="btn-ecom-buy" id="wish-explore-btn" style="margin-top:10px;">Explore Catalog</button></div>`
          : `<section class="ecom-shelf"><div class="ecom-grid">${wishedProds.map(renderShopProductCard).join('')}</div></section>`
      }
    `;

    const backToShop = () => {
      state.shopView = 'catalog';
      renderStoreNavbar();
      renderShopHome(root);
    };
    document.getElementById('wish-back-shop')?.addEventListener('click', backToShop);
    document.getElementById('wish-explore-btn')?.addEventListener('click', backToShop);

    root.querySelectorAll('[data-open-pdp]').forEach((el) => {
      el.addEventListener('click', () => openProductDetail(el.dataset.openPdp));
    });
    root.querySelectorAll('[data-pick-variant]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [pid, vid] = btn.dataset.pickVariant.split('::');
        state.selectedVariants[pid] = vid;
        renderWishlistView(root);
      });
    });
    root.querySelectorAll('[data-add-cart]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cartKey = btn.dataset.addCart;
        state.cart[cartKey] = (state.cart[cartKey] || 0) + 1;
        showToast('Moved to shopping cart!', 'success');
        renderStoreNavbar();
        renderWishlistView(root);
      });
    });
    root.querySelectorAll('[data-buy-now]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [productId, variantId] = btn.dataset.buyNow.split('::');
        await checkoutCartItems([{ productId, variantId: variantId || undefined, quantity: 1 }]);
      });
    });
    root.querySelectorAll('[data-toggle-wish]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = btn.dataset.toggleWish;
        state.wishlist = (state.wishlist || []).filter((id) => id !== pid);
        saveUserScopedPreference('ir_wishlist', state.wishlist);
        showToast('Removed from Wishlist.', 'info');
        renderStoreNavbar();
        renderWishlistView(root);
      });
    });
  }

  function renderShopHome(root) {
    if (state.shopView === 'wishlist') {
      renderWishlistView(root);
      return;
    }
    const products = state.shopProducts || [];
    const rawCats = Array.from(new Set(products.map((p) => p.category)));
    const categoryOrder = ['Smartphones', 'Appliances', 'Sports & Cycles', 'Fashion & Dresses', 'Wearables', 'Laptops', 'Displays', 'Audio Hardware', 'Peripherals', 'Accessories', 'Personal Hygiene'];
    rawCats.sort((a, b) => {
      const ia = categoryOrder.indexOf(a);
      const ib = categoryOrder.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    const categories = ['ALL', ...rawCats];

    const query = state.shopSearch.trim().toLowerCase();
    const f = state.shopFilters || { priceBucket: 'ALL', brands: [], minRating: 0, noCostEmiOnly: false, returnableOnly: false };
    const hasActiveFilters =
      f.priceBucket !== 'ALL' ||
      (Array.isArray(f.brands) && f.brands.length > 0) ||
      f.minRating > 0 ||
      f.noCostEmiOnly ||
      f.returnableOnly;

    const baseCategoryMatches = products.filter((p) => {
      const catOk = state.shopCategory === 'ALL' || p.category === state.shopCategory;
      const qOk =
        !query ||
        p.name.toLowerCase().includes(query) ||
        (p.brand || '').toLowerCase().includes(query) ||
        p.category.toLowerCase().includes(query) ||
        p.sku.toLowerCase().includes(query);
      return catOk && qOk;
    });

    const availableBrands = Array.from(new Set(baseCategoryMatches.map((p) => p.brand).filter(Boolean))).sort();

    let filtered = baseCategoryMatches.filter((p) => {
      const activeVar = getActiveVariant(p);
      const price = activeVar ? Number(activeVar.price) : Number(p.price);
      if (f.priceBucket === 'UNDER_10K' && price >= 10000) return false;
      if (f.priceBucket === '10K_35K' && (price < 10000 || price > 35000)) return false;
      if (f.priceBucket === '35K_75K' && (price <= 35000 || price > 75000)) return false;
      if (f.priceBucket === 'ABOVE_75K' && price <= 75000) return false;
      if (Array.isArray(f.brands) && f.brands.length > 0 && !f.brands.includes(p.brand)) return false;
      if (f.minRating > 0 && Number(getProductRating(p).stars) < f.minRating) return false;
      if (f.noCostEmiOnly && price < 3000) return false;
      if (f.returnableOnly && !p.isReturnable) return false;
      return true;
    });

    const getEffectivePrice = (p) => {
      const av = getActiveVariant(p);
      return av ? Number(av.price) : Number(p.price);
    };
    const getEffectiveMrp = (p) => {
      const av = getActiveVariant(p);
      return av && av.mrp ? Number(av.mrp) : (p.mrp ? Number(p.mrp) : getEffectivePrice(p));
    };

    if (state.shopSort === 'price_asc') {
      filtered = [...filtered].sort((a, b) => getEffectivePrice(a) - getEffectivePrice(b));
    } else if (state.shopSort === 'price_desc') {
      filtered = [...filtered].sort((a, b) => getEffectivePrice(b) - getEffectivePrice(a));
    } else if (state.shopSort === 'discount') {
      const disc = (p) => {
        const ep = getEffectivePrice(p);
        const em = getEffectiveMrp(p);
        return em > ep ? (em - ep) / em : 0;
      };
      filtered = [...filtered].sort((a, b) => disc(b) - disc(a));
    }

    const cartEntries = Object.entries(state.cart)
      .map(([cartKey, qty]) => {
        const [productId, variantId] = cartKey.split('::');
        const prod = products.find((p) => p.id === productId);
        if (!prod || qty <= 0) return null;
        const variants = Array.isArray(prod.variants) ? prod.variants : [];
        const variant = (variantId && variants.find((v) => v.id === variantId)) || variants[0] || null;
        const unitPrice = variant ? variant.price : prod.price;
        return { cartKey, prod, variant, unitPrice, qty };
      })
      .filter(Boolean);
    const cartCount = cartEntries.reduce((s, e) => s + e.qty, 0);
    const cartTotal = cartEntries.reduce((s, e) => s + e.unitPrice * e.qty, 0);

    // Build 4-card Flipkart/Amazon-style promo mosaic from real catalog products
    const promoCardSpecs = [
      {
        productId: 'prod-oneplus-15r',
        eyebrow: 'FLASH DEAL · 120W SUPERVOOC',
        headline: 'From ₹42,999*',
        sub: 'OnePlus 15R 5G · Electric Violet',
        badge: '10% OFF + Exchange',
        tone: 'promo-crimson',
      },
      {
        productId: 'prod-zfold8-ultra',
        eyebrow: 'FLAGSHIP FOLDABLE',
        headline: 'Save ₹15,000',
        sub: 'Galaxy Z Fold8 Ultra 5G',
        badge: '200MP ProVisual',
        tone: 'promo-violet',
      },
      {
        productId: 'prod-mbp-2026',
        eyebrow: 'PRO CREATOR SERIES',
        headline: 'Apple M5 Pro',
        sub: 'MacBook Pro 14" · 24GB RAM',
        badge: '15-Day AI Return',
        tone: 'promo-amber',
      },
      {
        productId: 'prod-iphone-16',
        eyebrow: 'BESTSELLER SERIES',
        headline: 'From ₹74,900',
        sub: 'iPhone 16 & 16 Plus 5G',
        badge: '+10% Credit Bonus',
        tone: 'promo-teal',
      },
    ];

    const promoMosaicHtml = promoCardSpecs
      .map((spec) => {
        const prod = products.find((p) => p.id === spec.productId) || products[0];
        if (!prod) return '';
        return `
          <article class="ecom-promo-card ${spec.tone}" data-open-pdp="${esc(prod.id)}" role="button" tabindex="0">
            <div class="ecom-promo-copy">
              <span class="ecom-promo-eyebrow">${esc(spec.eyebrow)}</span>
              <div class="ecom-promo-headline">${esc(spec.headline)}</div>
              <div class="ecom-promo-sub">${esc(spec.sub)}</div>
            </div>
            <div class="ecom-promo-stage">
              ${renderResilientImg(prod.referenceImageUrl, prod.name, prod.sku)}
            </div>
            <div class="ecom-promo-foot">${esc(spec.badge)}</div>
          </article>
        `;
      })
      .join('');

    const showShowcaseSections =
      state.shopCategory === 'ALL' && !query && state.shopSort === 'featured' && !hasActiveFilters;

    const filterSidebarHtml = `
      <aside class="ecom-filter-rail" aria-label="Product Filters">
        <div class="filter-rail-head">
          <strong>Filters</strong>
          ${hasActiveFilters ? `<button type="button" class="link-btn" id="btn-clear-shop-filters">Clear All</button>` : ''}
        </div>

        <div class="filter-group">
          <div class="filter-group-title">Price</div>
          ${[
            { key: 'ALL', label: 'All Prices' },
            { key: 'UNDER_10K', label: 'Under ₹10,000' },
            { key: '10K_35K', label: '₹10,000 – ₹35,000' },
            { key: '35K_75K', label: '₹35,000 – ₹75,000' },
            { key: 'ABOVE_75K', label: 'Above ₹75,000' },
          ]
            .map(
              (b) => `
            <label class="filter-check-row">
              <input type="radio" name="flt-price" value="${b.key}" ${f.priceBucket === b.key ? 'checked' : ''} />
              <span>${b.label}</span>
            </label>
          `
            )
            .join('')}
        </div>

        ${
          availableBrands.length > 1
            ? `
          <div class="filter-group">
            <div class="filter-group-title">Brand</div>
            ${availableBrands
              .map(
                (br) => `
              <label class="filter-check-row">
                <input type="checkbox" data-flt-brand="${esc(br)}" ${(f.brands || []).includes(br) ? 'checked' : ''} />
                <span>${esc(br)}</span>
              </label>
            `
              )
              .join('')}
          </div>
        `
            : ''
        }

        <div class="filter-group">
          <div class="filter-group-title">Customer Rating</div>
          ${[
            { val: 0, label: 'All Ratings' },
            { val: 4.7, label: '4.7★ & above' },
            { val: 4.5, label: '4.5★ & above' },
          ]
            .map(
              (r) => `
            <label class="filter-check-row">
              <input type="radio" name="flt-rating" value="${r.val}" ${Number(f.minRating) === r.val ? 'checked' : ''} />
              <span>${r.label}</span>
            </label>
          `
            )
            .join('')}
        </div>

        <div class="filter-group">
          <div class="filter-group-title">Benefits</div>
          <label class="filter-check-row">
            <input type="checkbox" id="flt-emi" ${f.noCostEmiOnly ? 'checked' : ''} />
            <span>No-Cost EMI Eligible</span>
          </label>
          <label class="filter-check-row">
            <input type="checkbox" id="flt-returnable" ${f.returnableOnly ? 'checked' : ''} />
            <span>AI Return Protected</span>
          </label>
        </div>
      </aside>
    `;

    let catalogSectionsHtml = '';
    if (filtered.length === 0 && showShowcaseSections) {
      catalogSectionsHtml = `<div class="empty-state"><h3>No matching products</h3><p>Try clearing your search or selecting another category.</p></div>`;
    } else if (showShowcaseSections) {
      const phones = filtered.filter((p) => p.category === 'Smartphones');
      const lifestyleAndAppliances = filtered.filter((p) =>
        ['Appliances', 'Sports & Cycles', 'Fashion & Dresses', 'Wearables'].includes(p.category)
      );
      const laptopsAndGear = filtered.filter(
        (p) =>
          p.category !== 'Smartphones' &&
          !['Appliances', 'Sports & Cycles', 'Fashion & Dresses', 'Wearables'].includes(p.category)
      );
      catalogSectionsHtml = `
        ${
          phones.length > 0
            ? `
          <section class="ecom-shelf is-flipkart-shelf">
            <div class="ecom-shelf-head">
              <div>
                <h2 class="ecom-shelf-title">Flagship Smartphones &amp; Foldables</h2>
                <p class="ecom-shelf-sub">Pick your color &amp; storage variant · 15-day instant exchange &amp; returns</p>
              </div>
              <button type="button" class="link-btn" data-shop-cat="Smartphones">View all Smartphones →</button>
            </div>
            <div class="ecom-grid">${phones.map(renderShopProductCard).join('')}</div>
          </section>
        `
            : ''
        }
        ${
          lifestyleAndAppliances.length > 0
            ? `
          <section class="ecom-shelf is-flipkart-shelf">
            <div class="ecom-shelf-head">
              <div>
                <h2 class="ecom-shelf-title">Home Appliances, Cycles, Fashion &amp; Wearables</h2>
                <p class="ecom-shelf-sub">Washing machines, MTB cycles, dresses, running shoes &amp; smartwatches with 1-click size/variant exchange</p>
              </div>
              <button type="button" class="link-btn" data-shop-cat="Fashion & Dresses">Explore Fashion →</button>
            </div>
            <div class="ecom-grid">${lifestyleAndAppliances.map(renderShopProductCard).join('')}</div>
          </section>
        `
            : ''
        }
        ${
          laptopsAndGear.length > 0
            ? `
          <section class="ecom-shelf">
            <div class="ecom-shelf-head">
              <div>
                <h2 class="ecom-shelf-title">Pro Laptops, Monitors &amp; Desk Essentials</h2>
                <p class="ecom-shelf-sub">Enterprise-grade gear backed by multimodal AI return triage</p>
              </div>
              <button type="button" class="link-btn" data-shop-cat="Laptops">Filter Laptops →</button>
            </div>
            <div class="ecom-grid">${laptopsAndGear.map(renderShopProductCard).join('')}</div>
          </section>
        `
            : ''
        }
      `;
    } else {
      catalogSectionsHtml = `
        <div class="ecom-browse-layout">
          ${filterSidebarHtml}
          <section class="ecom-shelf" style="margin-top:0;">
            <div class="ecom-shelf-head">
              <div>
                <h2 class="ecom-shelf-title">${esc(state.shopCategory === 'ALL' ? 'Filtered Catalog' : state.shopCategory)} (${filtered.length})</h2>
                <p class="ecom-shelf-sub">${query ? `Showing matches for "${esc(state.shopSearch)}"` : 'Refined by selected filters'}</p>
              </div>
              ${hasActiveFilters ? `<button type="button" class="link-btn" id="btn-reset-filters-inline">Reset Filters</button>` : ''}
            </div>
            ${
              filtered.length === 0
                ? `<div class="empty-state"><h3>No products match these filters</h3><p>Try widening your price range or clearing brand filters.</p></div>`
                : `<div class="ecom-grid">${filtered.map(renderShopProductCard).join('')}</div>`
            }
          </section>
        </div>
      `;
    }

    const catThumbMap = {};
    for (const p of products) {
      if (!catThumbMap[p.category] && p.referenceImageUrl) catThumbMap[p.category] = p.referenceImageUrl;
    }
    const catStripHtml = categories
      .map((c) => {
        const thumb = c === 'ALL'
          ? (products.find((p) => p.id === 'prod-zfold8-ultra')?.referenceImageUrl || products[0]?.referenceImageUrl)
          : catThumbMap[c];
        return `
          <button type="button" class="ecom-cat-pill ${state.shopCategory === c ? 'active' : ''}" data-shop-cat="${esc(c)}">
            <span class="ecom-cat-thumb">${thumb ? renderResilientImg(thumb, c, c) : ''}</span>
            <span class="ecom-cat-label">${esc(c === 'ALL' ? 'Top Deals' : c)}</span>
          </button>
        `;
      })
      .join('');

    const heroSlides = [
      {
        productId: 'prod-zfold8-ultra',
        kicker: 'GALAXY UNPACKED · FLAGSHIP LAUNCH',
        title: 'Samsung Galaxy Z Fold8 Ultra 5G',
        sub: '7.8" Dynamic AMOLED 2X · 200MP ProVisual Camera · Instant 15-Day Variant Exchange',
        price: '₹1,54,999',
        emi: 'No-Cost EMI from ₹25,833/mo',
        tone: 'hero-violet',
      },
      {
        productId: 'prod-mbp-2026',
        kicker: 'PRO CREATOR WORKSTATION',
        title: 'Apple 2026 MacBook Pro 14" (M5 Pro)',
        sub: '24GB Unified Memory · 1TB SSD · Liquid Retina XDR · Verified AI Return Protection',
        price: '₹1,89,900',
        emi: 'No-Cost EMI from ₹31,650/mo',
        tone: 'hero-slate',
      },
      {
        productId: 'prod-oneplus-15r',
        kicker: 'LIGHTNING DEAL · 18% OFF',
        title: 'OnePlus 15R 5G · Electric Violet',
        sub: '120W SUPERVOOC · Snapdragon Flagship · Earn +10% Store Credit Bonus on Returns',
        price: '₹42,999',
        emi: 'No-Cost EMI from ₹7,167/mo',
        tone: 'hero-crimson',
      },
    ];
    const activeSlideIdx = ((state.heroSlide || 0) % heroSlides.length + heroSlides.length) % heroSlides.length;
    const activeSlide = heroSlides[activeSlideIdx];
    const heroProd = products.find((p) => p.id === activeSlide.productId) || products[0];

    const recentProds = (state.recentlyViewed || [])
      .map((id) => products.find((p) => p.id === id))
      .filter(Boolean);

    root.innerHTML = `
      <!-- Flipkart-Style Visual Category Strip -->
      <section class="ecom-cat-strip" aria-label="Shop by Category">
        ${catStripHtml}
      </section>

      ${
        cartCount > 0
          ? `
      <div class="shop-bag-bar" id="shop-bag-bar">
        <div class="shop-bag-info">
          <strong>Shopping Cart:</strong> ${cartCount} item${cartCount > 1 ? 's' : ''} · <span class="mono">${formatWholeMoney(cartTotal)}</span>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-clear-bag">Clear Cart</button>
          <button type="button" class="btn-ecom-buy" id="btn-checkout-bag">Proceed to Checkout (${formatWholeMoney(cartTotal)})</button>
        </div>
      </div>
      `
          : ''
      }

      ${
        showShowcaseSections
          ? `
      <!-- Interactive Amazon / Flipkart Hero Carousel -->
      ${
        heroProd
          ? `
      <section class="ecom-hero-banner ${activeSlide.tone}" aria-label="Featured Launch Carousel">
        <button type="button" class="hero-arrow hero-prev" id="hero-prev" aria-label="Previous slide">‹</button>
        <div class="ecom-hero-content">
          <span class="ecom-hero-kicker">${esc(activeSlide.kicker)}</span>
          <h1 class="ecom-hero-title">${esc(activeSlide.title)}</h1>
          <p class="ecom-hero-sub">${esc(activeSlide.sub)}</p>
          <div class="ecom-hero-price-row">
            <strong class="mono ecom-hero-price">${esc(activeSlide.price)}</strong>
            <span class="ecom-hero-emi">${esc(activeSlide.emi)}</span>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button type="button" class="btn-hero-cta" data-open-pdp="${esc(heroProd.id)}">Shop Now →</button>
            <button type="button" class="btn-hero-ghost" data-buy-now="${esc(heroProd.id)}">Buy with EMI</button>
          </div>
        </div>
        <div class="ecom-hero-stage" data-open-pdp="${esc(heroProd.id)}" role="button" tabindex="0">
          ${renderResilientImg(heroProd.referenceImageUrl, heroProd.name, heroProd.sku)}
        </div>
        <button type="button" class="hero-arrow hero-next" id="hero-next" aria-label="Next slide">›</button>
        <div class="hero-dots">
          ${heroSlides.map((_, idx) => `<button type="button" class="hero-dot ${idx === activeSlideIdx ? 'active' : ''}" data-hero-dot="${idx}" aria-label="Slide ${idx + 1}"></button>`).join('')}
        </div>
      </section>
      `
          : ''
      }

      <!-- Trust & Service Strip -->
      <section class="ecom-trust-strip" aria-label="Store Guarantees">
        <div class="trust-pill"><strong>Free Next-Day Delivery</strong><span>On all orders across India</span></div>
        <div class="trust-pill"><strong>No-Cost EMI Available</strong><span>3 &amp; 6 Months · HDFC, ICICI, SBI</span></div>
        <div class="trust-pill"><strong>15–30 Day AI Returns</strong><span>Instant photo triage &amp; QR slip</span></div>
        <div class="trust-pill"><strong>+10% Store Credit Bonus</strong><span>Zero fee on wallet returns</span></div>
      </section>

      <!-- Flipkart / Amazon Multi-Card Promo Mosaic -->
      <section class="ecom-promo-mosaic" aria-label="Featured Promotions">
        ${promoMosaicHtml}
      </section>
      `
          : `
      <div class="ecom-sort-bar">
        <span class="section-caption">Showing ${filtered.length} product${filtered.length === 1 ? '' : 's'}</span>
        <div style="display:flex;align-items:center;gap:8px;">
          <label for="shop-sort-select" class="section-caption">Sort by:</label>
          <select id="shop-sort-select" class="ecom-sort-select">
            <option value="featured" ${state.shopSort === 'featured' ? 'selected' : ''}>Featured</option>
            <option value="discount" ${state.shopSort === 'discount' ? 'selected' : ''}>Biggest Discount</option>
            <option value="price_asc" ${state.shopSort === 'price_asc' ? 'selected' : ''}>Price: Low to High</option>
            <option value="price_desc" ${state.shopSort === 'price_desc' ? 'selected' : ''}>Price: High to Low</option>
          </select>
        </div>
      </div>
      `
      }

      ${catalogSectionsHtml}

      ${
        showShowcaseSections && recentProds.length > 0
          ? `
        <section class="ecom-shelf">
          <div class="ecom-shelf-head">
            <div>
              <h2 class="ecom-shelf-title">Recently Viewed by You</h2>
              <p class="ecom-shelf-sub">Pick up right where you left off</p>
            </div>
          </div>
          <div class="ecom-grid">${recentProds.map(renderShopProductCard).join('')}</div>
        </section>
      `
          : ''
      }

      <!-- 1st-Class E-Commerce Footer -->
      <footer class="ecom-footer">
        <button type="button" class="ecom-back-top" id="btn-back-to-top">Back to top ↑</button>
        <div class="ecom-footer-grid">
          <div>
            <h4>IntelliReturn.in</h4>
            <p>Enterprise e-commerce &amp; AI-powered reverse logistics platform built on Java Spring Boot, MySQL 8.0, and Gemini 2.5 Flash.</p>
          </div>
          <div>
            <h4>Shop Categories</h4>
            <button type="button" class="footer-link" data-shop-cat="Smartphones">Smartphones &amp; Foldables</button>
            <button type="button" class="footer-link" data-shop-cat="Laptops">MacBook &amp; Pro Laptops</button>
            <button type="button" class="footer-link" data-shop-cat="Displays">Ultrawide Monitors</button>
            <button type="button" class="footer-link" data-shop-cat="Audio Hardware">Studio Audio</button>
          </div>
          <div>
            <h4>Customer &amp; Returns</h4>
            <span>15–30 Day AI Return Protection</span>
            <span>1-Click Variant Exchange</span>
            <span>+10% Store Credit Wallet Bonus</span>
            <span>No-Cost EMI (3 &amp; 6 Months)</span>
          </div>
          <div>
            <h4>Enterprise Operations</h4>
            <span>Java 21 · Spring Boot 3.4</span>
            <span>9-State Strict FSM + Optimistic Locking</span>
            <a href="/api/docs" target="_blank" rel="noopener" class="footer-link">OpenAPI / Swagger Docs →</a>
          </div>
        </div>
        <div class="ecom-footer-bottom">
          <span>© 2026 IntelliReturn Enterprise RMA Platform</span>
          <span class="mono">Port 3000 · MySQL + Gemini 2.5 Flash</span>
        </div>
      </footer>
    `;

    document.getElementById('hero-prev')?.addEventListener('click', () => {
      state.heroSlide = (activeSlideIdx - 1 + heroSlides.length) % heroSlides.length;
      renderShopHome(root);
    });
    document.getElementById('hero-next')?.addEventListener('click', () => {
      state.heroSlide = (activeSlideIdx + 1) % heroSlides.length;
      renderShopHome(root);
    });
    root.querySelectorAll('[data-hero-dot]').forEach((dot) => {
      dot.addEventListener('click', () => {
        state.heroSlide = Number(dot.dataset.heroDot || 0);
        renderShopHome(root);
      });
    });
    document.getElementById('btn-back-to-top')?.addEventListener('click', () => {
      document.getElementById('main-workspace')?.scrollTo({ top: 0, behavior: 'smooth' });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    root.querySelectorAll('[data-toggle-wish]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = btn.dataset.toggleWish;
        const cur = new Set(state.wishlist || []);
        if (cur.has(pid)) {
          cur.delete(pid);
          showToast('Removed from Wishlist.', 'info');
        } else {
          cur.add(pid);
          showToast('Saved to Wishlist!', 'success');
        }
        state.wishlist = Array.from(cur);
        saveUserScopedPreference('ir_wishlist', state.wishlist);
        renderStoreNavbar();
        renderShopHome(root);
      });
    });

    document.getElementById('shop-sort-select')?.addEventListener('change', (e) => {
      state.shopSort = e.target.value;
      renderShopHome(root);
    });

    root.querySelectorAll('input[name="flt-price"]').forEach((r) => {
      r.addEventListener('change', () => {
        state.shopFilters.priceBucket = r.value;
        renderShopHome(root);
      });
    });
    root.querySelectorAll('[data-flt-brand]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const br = cb.dataset.fltBrand;
        const set = new Set(state.shopFilters.brands || []);
        if (cb.checked) set.add(br);
        else set.delete(br);
        state.shopFilters.brands = Array.from(set);
        renderShopHome(root);
      });
    });
    root.querySelectorAll('input[name="flt-rating"]').forEach((r) => {
      r.addEventListener('change', () => {
        state.shopFilters.minRating = Number(r.value || 0);
        renderShopHome(root);
      });
    });
    document.getElementById('flt-emi')?.addEventListener('change', (e) => {
      state.shopFilters.noCostEmiOnly = Boolean(e.target.checked);
      renderShopHome(root);
    });
    document.getElementById('flt-returnable')?.addEventListener('change', (e) => {
      state.shopFilters.returnableOnly = Boolean(e.target.checked);
      renderShopHome(root);
    });
    const resetFiltersFn = () => {
      state.shopFilters = { priceBucket: 'ALL', brands: [], minRating: 0, noCostEmiOnly: false, returnableOnly: false };
      renderShopHome(root);
    };
    document.getElementById('btn-clear-shop-filters')?.addEventListener('click', resetFiltersFn);
    document.getElementById('btn-reset-filters-inline')?.addEventListener('click', resetFiltersFn);

    root.querySelectorAll('[data-shop-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.shopCategory = btn.dataset.shopCat;
        renderStoreNavbar();
        renderShopHome(root);
      });
    });

    root.querySelectorAll('[data-open-pdp]').forEach((el) => {
      el.addEventListener('click', () => openProductDetail(el.dataset.openPdp));
    });

    root.querySelectorAll('[data-pick-variant]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [pid, vid] = btn.dataset.pickVariant.split('::');
        state.selectedVariants[pid] = vid;
        renderShopHome(root);
      });
    });

    root.querySelectorAll('[data-add-cart]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cartKey = btn.dataset.addCart;
        state.cart[cartKey] = (state.cart[cartKey] || 0) + 1;
        showToast('Added to shopping cart.', 'success');
        renderStoreNavbar();
        renderShopHome(root);
      });
    });

    root.querySelectorAll('[data-buy-now]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [productId, variantId] = btn.dataset.buyNow.split('::');
        await checkoutCartItems([{ productId, variantId: variantId || undefined, quantity: 1 }]);
      });
    });

    document.getElementById('btn-clear-bag')?.addEventListener('click', () => {
      state.cart = {};
      renderStoreNavbar();
      renderShopHome(root);
    });

    document.getElementById('btn-checkout-bag')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Placing Order...';
      const items = cartEntries.map((e) => ({
        productId: e.prod.id,
        variantId: e.variant ? e.variant.id : undefined,
        quantity: e.qty,
      }));
      try {
        await checkoutCartItems(items);
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    });
  }

  function renderCustomerWalletView(root) {
    const ledger = Array.isArray(state.walletTransactions) ? state.walletTransactions : [];
    const totalCredited = ledger.filter((t) => t.type === 'CREDIT').reduce((s, t) => s + Number(t.amount || 0), 0);
    const totalSpent = ledger.filter((t) => t.type === 'DEBIT').reduce((s, t) => s + Number(t.amount || 0), 0);

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">IntelliReturn Store Credit Wallet</h1>
        </div>
        <button type="button" class="btn-ecom-buy" id="wallet-shop-now">Shop &amp; Redeem Wallet →</button>
      </div>

      <section class="wallet-hero-card">
        <div>
          <div class="wallet-hero-kicker">AVAILABLE STORE CREDIT BALANCE</div>
          <div class="wallet-hero-bal mono">${formatMoney(state.walletBalance || 0)}</div>
          <p class="wallet-hero-sub">Instant checkout deduction · Earn <strong>+10% bonus</strong> whenever you choose Store Credit on returns.</p>
        </div>
        <div class="wallet-hero-stats">
          <div class="wallet-stat-box">
            <span>Total Earned</span>
            <strong class="mono">${formatMoney(totalCredited)}</strong>
          </div>
          <div class="wallet-stat-box">
            <span>Total Redeemed</span>
            <strong class="mono">${formatMoney(totalSpent)}</strong>
          </div>
        </div>
      </section>

      <section class="section-block">
        <div class="section-bar">
          <h2 class="section-heading">Wallet Activity Ledger</h2>
          <span class="section-caption">${ledger.length} transaction${ledger.length === 1 ? '' : 's'}</span>
        </div>
        ${
          ledger.length === 0
            ? `<div class="empty-state"><h3>No wallet transactions yet</h3><p>Your +10% Store Credit return bonuses and checkout redemptions will appear here.</p></div>`
            : `<div class="wallet-ledger-list">
                ${ledger
                  .map(
                    (tx) => `
                  <div class="wallet-tx-row">
                    <div>
                      <div class="wallet-tx-title">${esc(tx.title)}</div>
                      <div class="section-caption">${esc(tx.subtitle || '')} · ${formatDateOnly(tx.date)}</div>
                    </div>
                    <div class="wallet-tx-amt mono ${tx.type === 'CREDIT' ? 'is-credit' : 'is-debit'}">
                      ${tx.type === 'CREDIT' ? '+' : '−'}${formatMoney(tx.amount)}
                    </div>
                  </div>
                `
                  )
                  .join('')}
              </div>`
        }
      </section>
    `;

    document.getElementById('wallet-shop-now')?.addEventListener('click', () => {
      state.customerTab = 'shop';
      updateShellChrome();
      renderCustomerPortal();
    });
  }

  function buildOrderDeliveryStepper(status) {
    const st = status || 'DELIVERED';
    const stages = [
      { key: 'PLACED', label: 'Order Placed' },
      { key: 'SHIPPED', label: 'Shipped' },
      { key: 'OUT_FOR_DELIVERY', label: 'Out for Delivery' },
      { key: 'DELIVERED', label: 'Delivered' },
    ];
    let activeIdx = 3;
    if (st === 'PLACED') activeIdx = 0;
    else if (st === 'SHIPPED') activeIdx = 1;
    else if (st === 'OUT_FOR_DELIVERY') activeIdx = 2;

    return `
      <div class="order-stepper" aria-label="Order delivery progress">
        ${stages
          .map((s, idx) => {
            const cls = idx < activeIdx ? 'done' : idx === activeIdx ? (activeIdx === 3 ? 'done' : 'active') : '';
            return `
              <div class="order-step ${cls}">
                <span class="order-step-dot"></span>
                <span class="order-step-label">${esc(s.label)}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderCustomerAddressesView(root) {
    const addresses = state.customerAddresses || [];
    root.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">Saved Address Book</h1>
          <p class="section-caption" style="margin-top:4px;">Manage your delivery addresses. Your default address automatically appears in the top navbar and checkout.</p>
        </div>
        <div class="page-meta-inline">
          <span class="tabular">${addresses.length} saved address${addresses.length === 1 ? '' : 'es'}</span>
        </div>
      </div>

      <div class="addr-grid-layout">
        <section class="addr-list-panel">
          ${
            addresses.length === 0
              ? `<div class="empty-state"><h3>No saved addresses</h3><p>Add a delivery address using the form to speed up checkout.</p></div>`
              : `<div class="addr-cards-grid">
                  ${addresses
                    .map(
                      (a) => `
                    <article class="addr-card ${a.isDefault ? 'is-default' : ''}">
                      <div class="addr-card-head">
                        <span class="badge ${a.isDefault ? 'badge-success' : 'badge-muted'}">${esc(a.label)}${a.isDefault ? ' · Default' : ''}</span>
                        <div class="addr-card-actions">
                          ${
                            a.isDefault
                              ? ''
                              : `<button type="button" class="btn btn-secondary btn-sm" data-addr-default="${esc(a.id)}">Set Default</button>`
                          }
                          <button type="button" class="btn btn-secondary btn-sm" data-addr-delete="${esc(a.id)}">Remove</button>
                        </div>
                      </div>
                      <h3 class="addr-recipient">${esc(a.recipientName)}</h3>
                      <p class="addr-lines">${esc(a.addressLine)}</p>
                      <p class="addr-lines">${esc(a.city)}, ${esc(a.stateName)} — <strong class="mono">${esc(a.pincode)}</strong></p>
                      <p class="addr-phone">Phone: ${esc(a.phone)}</p>
                    </article>
                  `
                    )
                    .join('')}
                </div>`
          }
        </section>

        <section class="addr-form-panel">
          <h2 class="section-heading" style="margin-bottom:12px;">Add New Address</h2>
          <form id="addr-add-form" class="addr-form">
            <div class="addr-form-row">
              <label>Address Label
                <select id="addr-label" class="checkout-input">
                  <option value="Home">Home</option>
                  <option value="Office">Office</option>
                  <option value="Parents">Parents</option>
                  <option value="Other">Other</option>
                </select>
              </label>
              <label>Recipient Name
                <input type="text" id="addr-recipient" class="checkout-input" value="${esc(state.user?.fullName || '')}" required />
              </label>
            </div>
            <div class="addr-form-row">
              <label>Mobile Number
                <input type="text" id="addr-phone" class="checkout-input" value="+91 98450 11223" required />
              </label>
              <label>6-Digit Pincode
                <input type="text" id="addr-pincode" class="checkout-input" maxlength="6" placeholder="560066" required />
              </label>
            </div>
            <label>House / Flat / Street Address
              <input type="text" id="addr-line" class="checkout-input" placeholder="Flat 208, Whitefield Main Rd..." required />
            </label>
            <div class="addr-form-row">
              <label>City
                <input type="text" id="addr-city" class="checkout-input" placeholder="Bengaluru" required />
              </label>
              <label>State
                <input type="text" id="addr-state" class="checkout-input" value="Karnataka" required />
              </label>
            </div>
            <label class="addr-default-chk">
              <input type="checkbox" id="addr-make-default" checked />
              <span>Set as my default delivery address</span>
            </label>
            <button type="submit" class="btn btn-primary" id="addr-save-btn">Save Address</button>
          </form>
        </section>
      </div>
    `;

    root.querySelectorAll('[data-addr-default]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          state.customerAddresses = await Api.setDefaultCustomerAddress(btn.dataset.addrDefault);
          showToast('Default delivery address updated!', 'success');
          updateShellChrome();
          renderCustomerAddressesView(root);
        } catch {
          btn.disabled = false;
        }
      });
    });

    root.querySelectorAll('[data-addr-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          state.customerAddresses = await Api.deleteCustomerAddress(btn.dataset.addrDelete);
          showToast('Address removed.', 'info');
          updateShellChrome();
          renderCustomerAddressesView(root);
        } catch {
          btn.disabled = false;
        }
      });
    });

    document.getElementById('addr-add-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const saveBtn = document.getElementById('addr-save-btn');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        await Api.addCustomerAddress({
          label: document.getElementById('addr-label').value,
          recipientName: document.getElementById('addr-recipient').value.trim(),
          phone: document.getElementById('addr-phone').value.trim(),
          pincode: document.getElementById('addr-pincode').value.trim(),
          addressLine: document.getElementById('addr-line').value.trim(),
          city: document.getElementById('addr-city').value.trim(),
          stateName: document.getElementById('addr-state').value.trim(),
          isDefault: document.getElementById('addr-make-default').checked,
        });
        state.customerAddresses = await Api.getCustomerAddresses();
        showToast('New address saved to Address Book!', 'success');
        updateShellChrome();
        renderCustomerAddressesView(root);
      } catch {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Address';
      }
    });
  }

  function renderCustomerPortal() {
    const root = document.getElementById('portal-root');
    if (state.customerTab === 'shop') {
      renderShopHome(root);
      return;
    }
    if (state.customerTab === 'wallet') {
      renderCustomerWalletView(root);
      return;
    }
    if (state.customerTab === 'addresses') {
      renderCustomerAddressesView(root);
      return;
    }
    const showOrders = state.customerTab === 'all' || state.customerTab === 'orders';
    const showReturns = state.customerTab === 'all' || state.customerTab === 'returns';

    const ordersHtml =
      state.customerOrders.length === 0
        ? `<div class="empty-state"><h3>No delivered orders</h3><p>Delivered orders eligible for return will appear here.</p></div>`
        : state.customerOrders
            .map((order) => {
              const ordStatus = order.status || 'DELIVERED';
              const isDelivered = ordStatus === 'DELIVERED' || ordStatus === 'PARTIALLY_RETURNED' || ordStatus === 'RETURNED';
              const statusTone = isDelivered ? 'badge-success' : 'badge-warn';
              return `
          <article class="order-group">
            <div class="order-group-head">
              <div class="order-head-left">
                <span class="copy-inline">
                  <span class="order-id">${esc(order.orderNumber)}</span>
                  ${renderCopyBtn(order.orderNumber, 'Order ID')}
                </span>
                <span class="badge ${statusTone}">${esc(humanStatus(ordStatus))}</span>
                <span>·</span>
                <span>${isDelivered ? 'Delivered' : 'Expected'} ${formatDateOnly(order.deliveredDate)}</span>
                <span>·</span>
                <span class="mono">${formatMoney(order.totalAmount)}</span>
                ${order.paymentMethod ? `<span>·</span><span class="badge badge-muted">${esc(order.paymentMethod)}</span>` : ''}
                ${order.emiPlan ? `<span class="badge badge-success">${esc(order.emiPlan)}</span>` : ''}
                ${order.storeCreditApplied > 0 ? `<span class="badge badge-success">Wallet −${formatWholeMoney(order.storeCreditApplied)}</span>` : ''}
              </div>
              <div class="order-head-actions">
                ${
                  !isDelivered
                    ? `
                  <button type="button" class="btn btn-secondary btn-sm" data-advance-order="${esc(order.id)}">Advance Tracking</button>
                  <button type="button" class="btn btn-primary btn-sm" data-deliver-now="${esc(order.id)}">Simulate Delivery</button>
                `
                    : ''
                }
                <button type="button" class="btn btn-secondary btn-sm" data-download-invoice="${esc(order.id)}" data-order-num="${esc(order.orderNumber)}">
                  GST Invoice (PDF)
                </button>
              </div>
            </div>
            ${buildOrderDeliveryStepper(ordStatus)}
            ${order.deliveryAddress ? `<div class="order-addr-strip">Delivering to: ${esc(order.deliveryAddress)}${order.trackingNumber ? ` · AWB: <span class="mono">${esc(order.trackingNumber)}</span>` : ''}</div>` : ''}
            <div>
              ${order.orderItems
                .map((item) => {
                  const eligTone =
                    item.eligibilityStatus === 'Eligible for Return'
                      ? 'tone-emerald'
                      : item.eligibilityStatus === 'Return Window Expired'
                        ? 'tone-amber'
                        : 'tone-slate';
                  return `
                  <div class="order-item-row">
                    <div class="thumb-box">
                      ${renderResilientImg(item.referenceImageUrl, item.productName, item.sku)}
                    </div>
                    <div class="item-body">
                      <h4 class="item-name">${esc(item.productName)}</h4>
                      <div class="item-sub">
                        <span class="mono sku-token">${esc(item.sku)}</span>
                        ${item.variantName ? `<span>·</span><span class="badge badge-muted">${esc(item.variantName)}</span>` : ''}
                        <span>·</span>
                        <span class="tabular">${formatMoney(item.unitPrice)}</span>
                        <span>·</span>
                        <span>${item.remainingQuantity} of ${item.quantityPurchased} returnable</span>
                      </div>
                      <div class="item-elig-row">
                        <span class="status-inline ${eligTone}"><span class="status-dot" aria-hidden="true"></span>${esc(item.eligibilityStatus)}</span>
                        <span style="color:var(--ink-muted);">${esc(item.eligibilityReason)}</span>
                      </div>
                    </div>
                    <div class="order-item-action">
                      <button
                        type="button"
                        class="btn btn-secondary btn-sm"
                        data-open-rma="true"
                        data-order-id="${esc(order.id)}"
                        data-item-id="${esc(item.id)}"
                        ${item.eligible ? '' : 'disabled'}
                      >
                        Return / Exchange
                      </button>
                    </div>
                  </div>
                `;
                })
                .join('')}
            </div>
          </article>
        `;
            })
            .join('');

    const rmasHtml =
      state.customerRmas.length === 0
        ? `<div class="empty-state"><h3>No return requests</h3><p>Start a return from any eligible delivered item above.</p></div>`
        : state.customerRmas
            .map((rma) => {
              const pendingAge = formatPendingAge(rma);
              return `
          <article class="rma-panel" id="cust-rma-${esc(rma.rmaCode)}">
            <div class="rma-panel-top">
              <div>
                <div class="rma-title-line">
                  <span class="copy-inline">
                    <span class="rma-code">${esc(rma.rmaCode)}</span>
                    ${renderCopyBtn(rma.rmaCode, 'RMA code')}
                  </span>
                  ${renderStatusInline(rma.status)}
                  ${pendingAge ? `<span class="sla-age">· ${esc(pendingAge)}</span>` : ''}
                  <span style="color:var(--ink-faint);">·</span>
                  <span style="font-size:12px;color:var(--ink-secondary);">${esc(humanReason(rma.reasonCode))}</span>
                </div>
                <div class="item-sub" style="margin-top:4px;">
                  <strong style="color:var(--ink-primary);font-weight:600;">${esc(rma.productName)}</strong>
                  ${rma.variantName ? `<span>·</span><span class="badge badge-muted">${esc(rma.variantName)}</span>` : ''}
                  ${rma.exchangeVariant ? `<span>·</span><span class="badge badge-success">Exchange → ${esc(rma.exchangeVariant)}</span>` : ''}
                  <span>·</span>
                  <span class="mono sku-token">${esc(rma.sku)}</span>
                  <span>·</span>
                  <span>Qty ${rma.quantity}</span>
                  <span>·</span>
                  <span class="mono">${esc(rma.orderNumber)}</span>
                </div>
              </div>
              <div class="rma-amounts">
                <div class="amount-col">
                  <span class="amount-label">Refund</span>
                  <span class="amount-val">${formatMoney(rma.refundAmount)}</span>
                  <span class="gst-sub">Incl. 18% GST</span>
                </div>
                <div class="amount-col">
                  <span class="amount-label">Restocking fee</span>
                  <span class="amount-val">${formatMoney(rma.restockingFee)}</span>
                </div>
              </div>
            </div>

            ${buildFiveStageStepper(rma.status)}

            <div class="triage-note">
              <div class="triage-note-head">
                <span>AI Triage &amp; Fraud Guardrails</span>
                <span class="mono" style="font-weight:500;color:var(--ink-muted);">${esc(rma.aiRecommendedAction)} · ${rma.visionConfidenceScore}% confidence · Risk ${rma.fraudRiskScore}/100</span>
              </div>
              <div>${esc(rma.aiReasoningSummary)}</div>
              ${renderFraudSignalsHtml(rma.fraudSignals)}
            </div>

            <div class="rma-panel-foot">
              <span class="copy-inline">
                <span>Tracking <span class="mono">${esc(rma.trackingNumber || 'Pending')}</span></span>
                ${renderCopyBtn(rma.trackingNumber, 'tracking number')}
                <span>· Updated ${formatDateTime(rma.updatedAt)}</span>
              </span>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                ${
                  rma.status === 'APPROVED' || rma.status === 'AI_AUTO_APPROVED'
                    ? `<button type="button" class="btn btn-primary btn-sm" data-mark-shipped="${esc(rma.id)}" data-rma-code="${esc(rma.rmaCode)}">Mark as Shipped</button>`
                    : ''
                }
                ${
                  rma.status === 'APPROVED' || rma.status === 'AI_AUTO_APPROVED'
                    ? `<button type="button" class="btn btn-secondary btn-sm" data-carrier-webhook="${esc(rma.id)}" data-rma-code="${esc(rma.rmaCode)}">Simulate Carrier Pickup</button>`
                    : ''
                }
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  data-download-slip="${esc(rma.id)}"
                  data-rma-code="${esc(rma.rmaCode)}"
                >
                  Download QR Packing Slip
                </button>
              </div>
            </div>
          </article>
        `;
            })
            .join('');

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Orders &amp; Returns</h1>
        </div>
        <div class="page-meta-inline">
          <span class="wallet-pill is-light mono">Store Credit: ${formatMoney(state.walletBalance || 0)}</span>
          <span>·</span>
          <span class="tabular">${state.customerOrders.length} delivered orders</span>
          <span>·</span>
          <span class="tabular">${state.customerRmas.length} active RMAs</span>
        </div>
      </div>

      ${
        showOrders
          ? `
        <section class="section-block" id="section-customer-orders">
          <div class="section-bar">
            <h2 class="section-heading">Delivered orders</h2>
            <span class="section-caption">Eligibility calculated against 30-day return window and SKU rules</span>
          </div>
          <div class="orders-stack">${ordersHtml}</div>
        </section>
      `
          : ''
      }

      ${
        showReturns
          ? `
        <section class="section-block" id="section-customer-returns">
          <div class="section-bar">
            <h2 class="section-heading">Returns tracker</h2>
            <span class="section-caption">Live authorization status and downloadable QR packing slips</span>
          </div>
          <div class="rma-stack">${rmasHtml}</div>
        </section>
      `
          : ''
      }
    `;

    root.querySelectorAll('[data-open-rma]').forEach((btn) => {
      btn.addEventListener('click', () => openRmaModal(btn.dataset.orderId, btn.dataset.itemId));
    });

    root.querySelectorAll('[data-advance-order]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Updating...';
        try {
          const updated = await Api.advanceOrderDelivery(btn.dataset.advanceOrder, false);
          showToast(`Order ${updated.orderNumber} -> ${humanStatus(updated.status)}`, 'success');
          await loadCustomerPortal();
        } catch {
          btn.disabled = false;
          btn.textContent = 'Advance Tracking';
        }
      });
    });

    root.querySelectorAll('[data-deliver-now]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Delivering...';
        try {
          const updated = await Api.advanceOrderDelivery(btn.dataset.deliverNow, true);
          showToast(`Order ${updated.orderNumber} delivered! Returns are now unlocked.`, 'success');
          await loadCustomerPortal();
        } catch {
          btn.disabled = false;
          btn.textContent = 'Simulate Delivery';
        }
      });
    });

    root.querySelectorAll('[data-download-invoice]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const orig = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Generating PDF...';
        try {
          const filename = await Api.downloadOrderInvoice(btn.dataset.downloadInvoice, btn.dataset.orderNum);
          showToast(`Downloaded ${filename}`, 'success');
        } catch {
          // handled centrally
        } finally {
          btn.disabled = false;
          btn.textContent = orig;
        }
      });
    });

    root.querySelectorAll('[data-mark-shipped]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Updating...';
        try {
          await Api.markRmaShipped(btn.dataset.markShipped, {});
          showToast(`${btn.dataset.rmaCode} marked IN_TRANSIT.`, 'success');
          await loadCustomerPortal();
        } catch {
          btn.disabled = false;
          btn.textContent = 'Mark as Shipped';
        }
      });
    });

    root.querySelectorAll('[data-carrier-webhook]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const orig = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Syncing carrier...';
        try {
          const updated = await Api.simulateCarrierWebhook(btn.dataset.carrierWebhook);
          showToast(`${btn.dataset.rmaCode} carrier webhook -> ${humanStatus(updated.status)}`, 'success');
          await loadCustomerPortal();
        } catch {
          btn.disabled = false;
          btn.textContent = orig;
        }
      });
    });

    root.querySelectorAll('[data-download-slip]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const orig = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Generating PDF...';
        try {
          const filename = await Api.downloadPackingSlip(btn.dataset.downloadSlip, btn.dataset.rmaCode);
          showToast(`Downloaded ${filename}`, 'success');
        } catch {
          // handled centrally
        } finally {
          btn.disabled = false;
          btn.textContent = orig;
        }
      });
    });
  }

  function openRmaModal(orderId, itemId) {
    const order = state.customerOrders.find((o) => o.id === orderId);
    const item = order && order.orderItems.find((i) => i.id === itemId);
    if (!order || !item) return;

    state.selectedPhotoFile = null;
    document.getElementById('rma-order-id').value = order.id;
    document.getElementById('rma-item-id').value = item.id;
    document.getElementById('rma-modal-item-summary').textContent = `${item.productName}${item.variantName ? ` (${item.variantName})` : ''} · ${item.sku} · ${formatMoney(item.unitPrice)} · ${order.orderNumber}`;

    const exchangeWrap = document.getElementById('rma-exchange-wrap');
    const exchangeSelect = document.getElementById('rma-exchange-variant');
    if (exchangeWrap && exchangeSelect) {
      const prod = (state.shopProducts || []).find((p) => p.id === item.productId || p.sku === item.sku);
      const variants = prod && Array.isArray(prod.variants) ? prod.variants : [];
      exchangeSelect.innerHTML = '';
      const sameOpt = document.createElement('option');
      sameOpt.value = item.variantName || 'Same Variant Replacement';
      sameOpt.textContent = `Same Variant (${item.variantName || 'Standard Replacement'})`;
      exchangeSelect.appendChild(sameOpt);
      variants.forEach((v) => {
        const label = `${v.name} · ${v.storage}`;
        if (label !== item.variantName) {
          const opt = document.createElement('option');
          opt.value = label;
          opt.textContent = `Swap to ${label} (${v.stock} in stock)`;
          if (v.stock <= 0) opt.disabled = true;
          exchangeSelect.appendChild(opt);
        }
      });
      exchangeWrap.hidden = true;
    }

    const qtySelect = document.getElementById('rma-quantity');
    qtySelect.innerHTML = '';
    for (let i = 1; i <= Math.max(1, item.remainingQuantity); i += 1) {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `${i} unit${i > 1 ? 's' : ''} (${formatMoney(i * item.unitPrice)})`;
      qtySelect.appendChild(opt);
    }

    document.getElementById('rma-reason-code').value = 'DAMAGED_IN_TRANSIT';
    const resSelect = document.getElementById('rma-resolution');
    if (resSelect) resSelect.value = 'FULL_REFUND';
    document.getElementById('rma-customer-notes').value = '';
    resetPhotoDropzone();

    const previewEl = document.getElementById('rma-policy-preview');
    let simTimer = null;
    async function updateRmaPolicyPreview() {
      if (!previewEl) return;
      const qty = Math.max(1, Number(qtySelect.value || 1));
      const reason = document.getElementById('rma-reason-code').value;
      const preferredResolution = resSelect ? resSelect.value : 'FULL_REFUND';
      if (exchangeWrap) {
        exchangeWrap.hidden = preferredResolution !== 'REPLACEMENT';
      }

      const photoHint = document.getElementById('rma-photo-hint');
      const dropzoneEl = document.getElementById('rma-dropzone');
      if (photoHint) {
        if (reason === 'DAMAGED_IN_TRANSIT') {
          photoHint.className = 'label-required';
          photoHint.textContent = '(required for transit damage · JPEG/PNG/WEBP up to 5 MB)';
        } else {
          photoHint.className = 'label-optional';
          photoHint.textContent = '(optional, JPEG/PNG/WEBP up to 5 MB)';
          if (dropzoneEl) dropzoneEl.classList.remove('is-invalid');
        }
      }

      try {
        const sim = await Api.simulateCustomerRma({
          orderId: order.id,
          orderItemId: item.id,
          quantity: qty,
          reasonCode: reason,
          preferredResolution,
          hasPhoto: Boolean(state.selectedPhotoFile),
        });

        const fin = sim.financials || {};
        const elig = sim.eligibility || {};
        const gross = Number(fin.grossAmount || 0);
        const finalPayout = Number(fin.refundAmount || 0);
        const restockingFee = Number(fin.restockingFee || 0);
        const bonusCredit = Number(fin.retentionBonus || 0);
        const isFastTrack = Boolean(sim.eligible && sim.predictedPath === 'AI_AUTO_APPROVED');

        let pathReason = elig.reason || '';
        if (!sim.eligible) {
          pathReason = elig.reason || 'Ineligible for return under policy.';
        } else if (sim.velocityBlocked) {
          pathReason = 'Account return velocity/risk requires Support Review (Policy §5.1).';
        } else if (sim.highValueEscalation) {
          pathReason = 'Gross value exceeds ₹35,000 cap — routes to Support Review (Policy §2.4).';
        }

        const fastTrackTag = !sim.eligible
          ? `<span style="color:#DC2626;font-weight:600;">${esc(elig.badgeLabel || 'Ineligible')}</span>`
          : isFastTrack
            ? '<span style="color:#047857;font-weight:600;">Instant AI Fast-Track Eligible</span>'
            : '<span style="color:#B45309;font-weight:600;">Routes to Support Review</span>';

        const storeCreditPayout = Math.round(gross * 1.10 * 100) / 100;
        const totalGainOverCash = Math.round((storeCreditPayout - finalPayout) * 100) / 100;
        const retentionNudge =
          sim.eligible && preferredResolution !== 'STORE_CREDIT' && totalGainOverCash > 0
            ? `<div style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--border-subtle);font-size:11.5px;color:#047857;">
                 Tip: Switch to <strong>Instant Store Credit</strong> to receive <strong>${formatMoney(storeCreditPayout)}</strong> (+${formatMoney(totalGainOverCash)} bonus &amp; fee waiver).
               </div>`
            : '';

        previewEl.innerHTML = `
          <div style="width:100%;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
              <div class="policy-preview-left">
                <span class="policy-preview-title">Live Policy &amp; Payout Simulator</span>
                <span class="policy-preview-sub">${fastTrackTag}</span>
                <span class="policy-preview-sub" style="margin-top:2px;">${esc(pathReason)}</span>
              </div>
              <div class="policy-preview-right">
                <div class="policy-preview-amt">${formatMoney(finalPayout)}</div>
                <div class="policy-preview-sub mono">${
                  bonusCredit > 0
                    ? `+${formatMoney(bonusCredit)} bonus · ₹0 fee`
                    : restockingFee > 0
                      ? `Fee ${formatMoney(restockingFee)}`
                      : '₹0.00 fee'
                }</div>
              </div>
            </div>
            ${retentionNudge}
          </div>
        `;
      } catch {
        // Ignore transient simulation failures
      }
    }

    const scheduleSim = () => {
      if (simTimer) window.clearTimeout(simTimer);
      simTimer = window.setTimeout(updateRmaPolicyPreview, 120);
    };
    state.refreshRmaSimulator = scheduleSim;
    qtySelect.onchange = scheduleSim;
    document.getElementById('rma-reason-code').onchange = scheduleSim;
    if (resSelect) resSelect.onchange = scheduleSim;
    updateRmaPolicyPreview();

    document.getElementById('rma-triage-loader').hidden = true;
    document.getElementById('rma-triage-result').hidden = true;
    document.getElementById('rma-modal-actions').hidden = false;
    document.getElementById('btn-submit-rma').disabled = false;
    document.getElementById('rma-modal-backdrop').hidden = false;
    document.getElementById('rma-customer-notes').focus();
  }

  function closeRmaModal() {
    document.getElementById('rma-modal-backdrop').hidden = true;
    state.selectedPhotoFile = null;
  }

  function resetPhotoDropzone() {
    state.selectedPhotoFile = null;
    const input = document.getElementById('rma-photo-input');
    if (input) input.value = '';
    const dropzoneEl = document.getElementById('rma-dropzone');
    if (dropzoneEl) dropzoneEl.classList.remove('is-invalid');
    document.getElementById('rma-dropzone-prompt').hidden = false;
    document.getElementById('rma-dropzone-preview').hidden = true;
    document.getElementById('rma-preview-img').src =
      "data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D'http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg'%20width%3D'1'%20height%3D'1'%2F%3E";
    if (typeof state.refreshRmaSimulator === 'function') state.refreshRmaSimulator();
  }

  function handleSelectedPhoto(file) {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      showToast('Select a JPEG, PNG, or WEBP image file.', 'warning');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showToast('Image must be 5 MB or smaller.', 'warning');
      return;
    }
    state.selectedPhotoFile = file;
    if (typeof state.refreshRmaSimulator === 'function') state.refreshRmaSimulator();
    const dropzoneEl = document.getElementById('rma-dropzone');
    if (dropzoneEl) dropzoneEl.classList.remove('is-invalid');
    const reader = new FileReader();
    reader.onload = (ev) => {
      document.getElementById('rma-preview-img').src = ev.target.result;
      document.getElementById('rma-preview-filename').textContent = `${file.name} (${Math.round(file.size / 1024)} KB)`;
      document.getElementById('rma-dropzone-prompt').hidden = true;
      document.getElementById('rma-dropzone-preview').hidden = false;
    };
    reader.readAsDataURL(file);
  }

  async function submitReturnRequest(event) {
    event.preventDefault();
    const orderId = document.getElementById('rma-order-id').value;
    const orderItemId = document.getElementById('rma-item-id').value;
    const quantity = document.getElementById('rma-quantity').value;
    const reasonCode = document.getElementById('rma-reason-code').value;
    const preferredResolution = document.getElementById('rma-resolution')?.value || 'FULL_REFUND';
    const exchangeVariant = document.getElementById('rma-exchange-variant')?.value || '';
    const customerNotes = document.getElementById('rma-customer-notes').value.trim();

    if (!customerNotes) {
      showToast('Enter return details before submitting.', 'warning');
      document.getElementById('rma-customer-notes').focus();
      return;
    }

    if (reasonCode === 'DAMAGED_IN_TRANSIT' && !state.selectedPhotoFile) {
      const dropzoneEl = document.getElementById('rma-dropzone');
      if (dropzoneEl) {
        dropzoneEl.classList.add('is-invalid');
        dropzoneEl.focus();
      }
      showToast('Photo proof is required for Damaged in Transit claims under Policy §2.1.', 'warning');
      return;
    }

    const formData = new FormData();
    formData.append('orderId', orderId);
    formData.append('orderItemId', orderItemId);
    formData.append('quantity', quantity);
    formData.append('reasonCode', reasonCode);
    formData.append('preferredResolution', preferredResolution);
    if (preferredResolution === 'REPLACEMENT' && exchangeVariant) {
      formData.append('exchangeVariant', exchangeVariant);
    }
    formData.append('customerNotes', customerNotes);
    if (state.selectedPhotoFile) formData.append('proofImage', state.selectedPhotoFile);

    const loader = document.getElementById('rma-triage-loader');
    const submitBtn = document.getElementById('btn-submit-rma');
    const resultEl = document.getElementById('rma-triage-result');

    loader.hidden = false;
    resultEl.hidden = true;
    submitBtn.disabled = true;

    try {
      const created = await Api.createCustomerRma(formData);
      loader.hidden = true;
      resultEl.hidden = false;
      resultEl.innerHTML = `
        <div class="rma-title-line" style="margin-bottom:6px;">
          <span class="rma-code">${esc(created.rmaCode)}</span>
          ${renderStatusInline(created.status)}
          <span class="mono" style="font-size:11.5px;color:var(--ink-muted);">${created.visionConfidenceScore}% confidence</span>
        </div>
        <p style="margin:0 0 8px;font-size:12.5px;color:var(--ink-secondary);">${esc(created.aiReasoningSummary)}</p>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <span class="mono" style="font-size:12px;">Refund ${formatMoney(created.refundAmount)} · Fee ${formatMoney(created.restockingFee)}</span>
          <button type="button" class="btn btn-primary btn-sm" id="btn-done-rma-modal">View in tracker</button>
        </div>
      `;
      document.getElementById('rma-modal-actions').hidden = true;
      document.getElementById('btn-done-rma-modal').addEventListener('click', () => {
        closeRmaModal();
        const tracker = document.getElementById('section-customer-returns');
        if (tracker) tracker.scrollIntoView({ behavior: 'smooth' });
      });

      showToast(`Created ${created.rmaCode} (${humanStatus(created.status)})`, 'success');
      await loadCustomerPortal();
    } catch {
      loader.hidden = true;
      submitBtn.disabled = false;
    }
  }

  // ============================================================================
  // PORTAL B: SUPPORT AGENT / ADMIN PORTAL
  // ============================================================================

  async function loadAdminPortal() {
    try {
      const [analytics, queue, walletsData, catalogData, notifRes] = await Promise.all([
        Api.getAdminAnalytics(),
        Api.getAdminQueue(state.adminFilter === 'WALLETS' || state.adminFilter === 'CATALOG' ? 'ALL' : state.adminFilter),
        Api.getAdminWallets().catch(() => null),
        Api.getAdminCatalog().catch(() => []),
        Api.getNotifications().catch(() => ({ unreadCount: 0, notifications: [] })),
      ]);
      state.adminAnalytics = analytics;
      state.adminQueue = Array.isArray(queue) ? queue : [];
      state.adminWallets = walletsData;
      state.adminCatalog = Array.isArray(catalogData) ? catalogData : [];
      state.notifications = Array.isArray(notifRes?.notifications) ? notifRes.notifications : [];
      state.unreadNotifications = Number(notifRes?.unreadCount || 0);
      updateShellChrome();
      renderAdminPortal();
    } catch {
      document.getElementById('portal-root').innerHTML = `
        <div class="empty-state">
          <h3>Unable to load support queue</h3>
          <p>Verify permissions or switch workspace in the sidebar.</p>
        </div>
      `;
    }
  }

  async function applyAdminFilter(filterKey) {
    state.adminFilter = filterKey;
    state.adminSelectedIndex = -1;
    if (filterKey === 'WALLETS') {
      state.adminWallets = await Api.getAdminWallets().catch(() => state.adminWallets);
      Charts.destroyCharts();
      updateShellChrome();
      renderAdminPortal();
      return;
    }
    if (filterKey === 'CATALOG') {
      state.adminCatalog = await Api.getAdminCatalog().catch(() => state.adminCatalog);
      Charts.destroyCharts();
      updateShellChrome();
      renderAdminPortal();
      return;
    }
    const queue = await Api.getAdminQueue(state.adminFilter);
    state.adminQueue = Array.isArray(queue) ? queue : [];
    Charts.destroyCharts();
    updateShellChrome();
    renderAdminPortal();
  }

  function renderAdminWalletsView(root) {
    const data = state.adminWallets || { totalBalance: 0, customerCount: 0, wallets: [] };
    const wallets = Array.isArray(data.wallets) ? data.wallets : [];
    const activeWallets = wallets.filter((w) => Number(w.storeCreditBalance || 0) > 0).length;

    root.innerHTML = `
      <div class="page-header">
        <h1 class="page-title">Customer Wallets &amp; Retained Credits</h1>
        <div class="page-meta-inline" style="gap:10px;">
          ${renderAiEngineBadge()}
          <span class="mono">${wallets.length} customers</span>
        </div>
      </div>

      <section class="kpi-strip" aria-label="Customer Wallet KPIs">
        <div class="kpi-cell">
          <div class="kpi-label">Total customer wallet pool</div>
          <div class="kpi-value is-emerald tabular">${formatMoney(data.totalBalance || 0)}</div>
          <div class="kpi-sub">Retained inside IntelliReturn</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Registered customers</div>
          <div class="kpi-value tabular">${wallets.length}</div>
          <div class="kpi-sub">Active @gmail.com accounts</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Funded wallets</div>
          <div class="kpi-value tabular">${activeWallets}</div>
          <div class="kpi-sub">Holding store credit &gt; ₹0</div>
        </div>
      </section>

      <section class="surface">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Customer Name</th>
                <th>Email</th>
                <th class="col-num">Wallet Balance</th>
                <th class="col-num">Orders</th>
                <th class="col-num">RMAs</th>
                <th class="col-num">Account Risk</th>
              </tr>
            </thead>
            <tbody>
              ${
                wallets.length === 0
                  ? `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--ink-muted);">No customer accounts found.</td></tr>`
                  : wallets
                      .map(
                        (w) => `
                  <tr>
                    <td><strong>${esc(w.fullName)}</strong></td>
                    <td class="mono">${esc(w.email)}</td>
                    <td class="col-num mono"><strong style="color:#047857;">${formatMoney(w.storeCreditBalance || 0)}</strong></td>
                    <td class="col-num tabular">${w.orderCount}</td>
                    <td class="col-num tabular">${w.rmaCount}</td>
                    <td class="col-num">${renderFraudScore(w.fraudRiskScore)}</td>
                  </tr>
                `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  function renderAdminCatalogView(root) {
    const items = state.adminCatalog || [];
    const totalSellable = items.reduce((s, p) => s + Number(p.sellableStock || 0), 0);
    const lowStockCount = items.filter((p) => Number(p.sellableStock || 0) <= 5).length;

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Catalog &amp; Inventory Manager</h1>
          <p class="section-caption" style="margin-top:4px;">Restock live SKUs, monitor low-stock alerts, or publish new products directly to the storefront.</p>
        </div>
        <div class="page-meta-inline">
          <button type="button" class="btn btn-primary btn-sm" id="btn-toggle-add-prod">+ Add New Product</button>
        </div>
      </div>

      <section class="kpi-grid" style="margin-bottom:20px;">
        <div class="kpi-card">
          <span class="kpi-label">Active SKUs</span>
          <span class="kpi-value tabular">${items.length}</span>
          <span class="kpi-sub">Published in storefront</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Total Sellable Units</span>
          <span class="kpi-value tabular tone-emerald">${totalSellable}</span>
          <span class="kpi-sub">Ready for instant dispatch</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Low Stock Alerts (&le; 5)</span>
          <span class="kpi-value tabular ${lowStockCount > 0 ? 'tone-amber' : ''}">${lowStockCount}</span>
          <span class="kpi-sub">SKUs needing replenishment</span>
        </div>
      </section>

      <section class="admin-add-prod-panel" id="admin-add-prod-panel" hidden>
        <h2 class="section-heading" style="margin-bottom:12px;">Publish New Storefront Product</h2>
        <form id="admin-add-prod-form" class="addr-form">
          <div class="addr-form-row">
            <label>SKU Code
              <input type="text" id="np-sku" class="checkout-input" placeholder="SKU-SON-WH6" required />
            </label>
            <label>Product Name
              <input type="text" id="np-name" class="checkout-input" placeholder="Sony WH-1000XM6 Wireless ANC Headphones" required />
            </label>
          </div>
          <div class="addr-form-row">
            <label>Brand
              <input type="text" id="np-brand" class="checkout-input" placeholder="Sony" required />
            </label>
            <label>Category
              <select id="np-cat" class="checkout-input">
                <option value="Smartphones">Smartphones</option>
                <option value="Laptops">Laptops</option>
                <option value="Audio">Audio</option>
                <option value="Appliances">Appliances</option>
                <option value="Wearables">Wearables</option>
                <option value="Cycles & Fitness">Cycles &amp; Fitness</option>
                <option value="Fashion & Dresses">Fashion &amp; Dresses</option>
              </select>
            </label>
          </div>
          <div class="addr-form-row">
            <label>Selling Price (INR)
              <input type="number" id="np-price" class="checkout-input" min="1" placeholder="29990" required />
            </label>
            <label>MRP (INR)
              <input type="number" id="np-mrp" class="checkout-input" min="1" placeholder="34990" required />
            </label>
          </div>
          <div class="addr-form-row">
            <label>Initial Stock
              <input type="number" id="np-stock" class="checkout-input" min="0" value="15" required />
            </label>
            <label>Return Window (Days)
              <input type="number" id="np-window" class="checkout-input" min="0" value="15" required />
            </label>
          </div>
          <label>Short Description
            <input type="text" id="np-desc" class="checkout-input" placeholder="Enterprise verified product with AI return protection..." />
          </label>
          <div style="display:flex;gap:10px;">
            <button type="submit" class="btn btn-primary" id="np-submit-btn">Publish Product</button>
            <button type="button" class="btn btn-secondary" id="np-cancel-btn">Cancel</button>
          </div>
        </form>
      </section>

      <div class="table-card">
        <table class="data-table">
          <thead>
            <tr>
              <th>Product</th>
              <th>SKU &amp; Category</th>
              <th class="num">Price</th>
              <th class="num">Sellable</th>
              <th class="num">Refurb</th>
              <th>Quick Restock</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (p) => `
              <tr>
                <td>
                  <div style="display:flex;align-items:center;gap:10px;">
                    <div class="thumb-box" style="width:40px;height:40px;">
                      ${renderResilientImg(p.referenceImageUrl, p.name, p.sku)}
                    </div>
                    <div>
                      <strong>${esc(p.name)}</strong>
                      <div class="section-caption">${esc(p.brand || '')}</div>
                    </div>
                  </div>
                </td>
                <td>
                  <span class="mono sku-token">${esc(p.sku)}</span>
                  <div class="section-caption">${esc(p.category)}</div>
                </td>
                <td class="num mono">${formatWholeMoney(p.price)}</td>
                <td class="num">
                  <span class="badge ${Number(p.sellableStock) <= 5 ? 'badge-warn' : 'badge-success'} mono">${p.sellableStock}</span>
                </td>
                <td class="num mono">${p.refurbStock || 0}</td>
                <td>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-secondary btn-sm" data-stock-id="${esc(p.id)}" data-delta="10">+10</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-stock-id="${esc(p.id)}" data-delta="1">+1</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-stock-id="${esc(p.id)}" data-delta="-1">−1</button>
                  </div>
                </td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    const panel = document.getElementById('admin-add-prod-panel');
    document.getElementById('btn-toggle-add-prod')?.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
    });
    document.getElementById('np-cancel-btn')?.addEventListener('click', () => {
      panel.hidden = true;
    });

    document.getElementById('admin-add-prod-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = document.getElementById('np-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Publishing...';
      try {
        await Api.createAdminProduct({
          sku: document.getElementById('np-sku').value.trim(),
          name: document.getElementById('np-name').value.trim(),
          brand: document.getElementById('np-brand').value.trim(),
          category: document.getElementById('np-cat').value,
          price: Number(document.getElementById('np-price').value),
          mrp: Number(document.getElementById('np-mrp').value),
          stock: Number(document.getElementById('np-stock').value),
          returnWindowDays: Number(document.getElementById('np-window').value),
          description: document.getElementById('np-desc').value.trim(),
        });
        showToast('New product published to storefront!', 'success');
        state.adminCatalog = await Api.getAdminCatalog();
        updateShellChrome();
        renderAdminCatalogView(root);
      } catch {
        btn.disabled = false;
        btn.textContent = 'Publish Product';
      }
    });

    root.querySelectorAll('[data-stock-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const updated = await Api.adjustAdminProductStock(btn.dataset.stockId, Number(btn.dataset.delta), 0);
          state.adminCatalog = state.adminCatalog.map((p) => (p.id === updated.id ? updated : p));
          showToast(`${updated.sku} stock -> ${updated.sellableStock}`, 'success');
          renderAdminCatalogView(root);
        } catch {
          btn.disabled = false;
        }
      });
    });
  }

  function renderAdminPortal() {
    const root = document.getElementById('portal-root');
    if (state.adminFilter === 'WALLETS') {
      renderAdminWalletsView(root);
      return;
    }
    if (state.adminFilter === 'CATALOG') {
      renderAdminCatalogView(root);
      return;
    }
    const a = state.adminAnalytics || {
      pendingReviewCount: 0,
      aiAutoApprovalRate: 0,
      totalRefundVolume: 0,
      highRiskFraudCount: 0,
      totalRmas: 0,
    };

    const filterTabs = [
      { key: 'ALL', label: 'All RMAs' },
      { key: 'PENDING_REVIEW', label: 'Pending Review' },
      { key: 'AI_AUTO_APPROVED', label: 'AI Auto-Approved' },
      { key: 'HIGH_RISK', label: 'High Risk' },
    ];
    const headerTitleMap = {
      ALL: 'Returns Triage Queue',
      PENDING_REVIEW: 'Pending Review Queue',
      AI_AUTO_APPROVED: 'AI Auto-Approved Queue',
      HIGH_RISK: 'High-Risk Fraud Alerts',
    };
    const isOverview = state.adminFilter === 'ALL';

    root.innerHTML = `
      <div class="page-header">
        <h1 class="page-title">${esc(headerTitleMap[state.adminFilter] || 'Returns Triage Queue')}</h1>
        <div class="page-meta-inline" style="gap:10px;">
          ${renderAiEngineBadge()}
          <span class="mono">${state.adminQueue.length} ${isOverview ? 'total' : 'matching'} RMAs</span>
        </div>
      </div>

      ${
        isOverview
          ? `
      <!-- Unified Executive KPI Strip -->
      <section class="kpi-strip" aria-label="Executive KPIs">
        <div class="kpi-cell">
          <div class="kpi-label">Pending human review</div>
          <div class="kpi-value tabular">${a.pendingReviewCount}</div>
          <div class="kpi-sub">Awaiting agent decision</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">AI auto-approval rate</div>
          <div class="kpi-value is-emerald tabular">${Number(a.aiAutoApprovalRate || 0).toFixed(1)}%</div>
          <div class="kpi-sub">Straight-through triage</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Total refund volume</div>
          <div class="kpi-value tabular">${formatMoney(a.totalRefundVolume)}</div>
          <div class="kpi-sub">Excludes rejected claims</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">High-risk fraud alerts</div>
          <div class="kpi-value is-crimson tabular">${a.highRiskFraudCount}</div>
          <div class="kpi-sub">Fraud score &ge; 70</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Revenue retained</div>
          <div class="kpi-value is-emerald tabular">${formatMoney(a.revenueRetained || 0)}</div>
          <div class="kpi-sub">${Number(a.retentionRate || 0).toFixed(1)}% Store Credit / Exchange</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Circular ESG recovery</div>
          <div class="kpi-value is-emerald tabular">${Number(a.esg?.ewasteDivertedKg || 0).toFixed(2)} kg</div>
          <div class="kpi-sub">${formatMoney(a.esg?.recoveryValue || 0)} recovered (${Number(a.esg?.recoveryRate ?? a.esg?.circularRecoveryRate ?? 0).toFixed(0)}%)</div>
        </div>
      </section>

      <!-- Analytics Charts -->
      <section class="charts-row" aria-label="Return Analytics Charts">
        <div class="chart-panel">
          <div class="chart-head">
            <h2 class="chart-title">AI triage breakdown</h2>
            <span class="chart-sub">Auto-approved · Pending · Rejected</span>
          </div>
          <div class="chart-box">
            <canvas id="chart-triage-breakdown" aria-label="AI Triage Breakdown Doughnut Chart"></canvas>
          </div>
        </div>
        <div class="chart-panel">
          <div class="chart-head">
            <h2 class="chart-title">Returns by reason code</h2>
            <span class="chart-sub">Volume by return driver</span>
          </div>
          <div class="chart-box">
            <canvas id="chart-reason-codes" aria-label="Returns by Reason Code Bar Chart"></canvas>
          </div>
        </div>
      </section>
      `
          : ''
      }

      <!-- AI-Triaged Return Queue -->
      <section class="surface" aria-label="AI-Triaged Return Queue">
        <div class="table-toolbar">
          <div class="filter-tabs" role="tablist" aria-label="Queue Filters">
            ${filterTabs
              .map(
                (t) => `
              <button
                type="button"
                role="tab"
                aria-selected="${state.adminFilter === t.key ? 'true' : 'false'}"
                class="filter-tab ${state.adminFilter === t.key ? 'active' : ''}"
                data-queue-filter="${t.key}"
              >
                ${esc(t.label)}
              </button>
            `
              )
              .join('')}
          </div>
          <div class="table-toolbar-right">
            <input
              type="search"
              class="search-input"
              id="admin-queue-search"
              placeholder="Filter by RMA, customer, SKU..."
              value="${esc(state.adminSearch)}"
              aria-label="Search RMA queue"
            />
            <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-density" title="Toggle table row density">
              ${state.adminCompact ? 'Comfortable rows' : 'Compact rows'}
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-export-csv" title="Export visible queue as CSV">
              Export CSV
            </button>
          </div>
        </div>
        <div class="table-scroll" id="admin-queue-table-wrap"></div>
      </section>
    `;

    if (isOverview) Charts.renderAdminCharts(a);
    renderAdminQueueTable();

    root.querySelectorAll('[data-queue-filter]').forEach((tab) => {
      tab.addEventListener('click', () => applyAdminFilter(tab.dataset.queueFilter));
    });

    document.getElementById('admin-queue-search').addEventListener('input', (e) => {
      state.adminSearch = e.target.value;
      state.adminSelectedIndex = -1;
      renderAdminQueueTable();
    });

    document.getElementById('btn-toggle-density').addEventListener('click', (e) => {
      state.adminCompact = !state.adminCompact;
      e.currentTarget.textContent = state.adminCompact ? 'Comfortable rows' : 'Compact rows';
      renderAdminQueueTable();
    });

    document.getElementById('btn-export-csv').addEventListener('click', exportAdminQueueCsv);
  }

  function getFilteredSortedAdminRows() {
    const query = state.adminSearch.trim().toLowerCase();
    const filtered = state.adminQueue.filter((r) => {
      if (!query) return true;
      return (
        r.rmaCode.toLowerCase().includes(query) ||
        r.customerName.toLowerCase().includes(query) ||
        r.productName.toLowerCase().includes(query) ||
        r.sku.toLowerCase().includes(query)
      );
    });

    const dir = state.adminSortDir === 'asc' ? 1 : -1;
    const key = state.adminSortKey;

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      if (key === 'amount') {
        cmp = Number(a.refundAmount || 0) - Number(b.refundAmount || 0);
      } else if (key === 'vision') {
        cmp = Number(a.visionConfidenceScore || 0) - Number(b.visionConfidenceScore || 0);
      } else if (key === 'fraud') {
        cmp = Number(a.fraudRiskScore || 0) - Number(b.fraudRiskScore || 0);
      } else if (key === 'status') {
        cmp = String(a.status).localeCompare(String(b.status));
      } else {
        cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      }
      return cmp * dir;
    });
  }

  function exportAdminQueueCsv() {
    const rows = getFilteredSortedAdminRows();
    if (rows.length === 0) {
      showToast('No rows available to export.', 'warning');
      return;
    }
    const headers = [
      'RMA Code',
      'Order Number',
      'Customer',
      'Product',
      'SKU',
      'Qty',
      'Refund INR',
      'Restocking Fee INR',
      'Status',
      'AI Action',
      'Vision Confidence %',
      'Fraud Risk',
      'Tracking Number',
      'Created At',
    ];
    const csvCell = (val) => {
      let s = String(val ?? '');
      if (/^[=+\-@\t\r]/.test(s)) {
        s = "'" + s;
      }
      return `"${s.replace(/"/g, '""')}"`;
    };
    const lines = [
      headers.map(csvCell).join(','),
      ...rows.map((r) =>
        [
          r.rmaCode,
          r.orderNumber,
          r.customerName,
          r.productName,
          r.sku,
          r.quantity,
          Number(r.refundAmount || 0).toFixed(2),
          Number(r.restockingFee || 0).toFixed(2),
          r.status,
          r.aiRecommendedAction,
          r.visionConfidenceScore,
          r.fraudRiskScore,
          r.trackingNumber,
          r.createdAt,
        ]
          .map(csvCell)
          .join(',')
      ),
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `intellireturn-queue-${state.adminFilter.toLowerCase()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`Exported ${rows.length} RMAs to CSV`, 'success');
  }

  function sortIndicator(colKey) {
    if (state.adminSortKey !== colKey) return '';
    return `<span class="sort-ind" aria-hidden="true">${state.adminSortDir === 'asc' ? '↑' : '↓'}</span>`;
  }

  function renderAdminQueueTable() {
    const wrap = document.getElementById('admin-queue-table-wrap');
    if (!wrap) return;

    const rows = getFilteredSortedAdminRows();

    if (rows.length === 0) {
      wrap.innerHTML = `<div style="padding:36px;text-align:center;color:var(--ink-muted);">No RMAs match the active filter.</div>`;
      return;
    }

    if (state.adminSelectedIndex >= rows.length) {
      state.adminSelectedIndex = rows.length - 1;
    }

    wrap.innerHTML = `
      <table class="data-table ${state.adminCompact ? 'is-compact' : ''}">
        <thead>
          <tr>
            <th>RMA Code</th>
            <th>Customer &amp; Product</th>
            <th class="num sortable" data-sort="amount">Amount ${sortIndicator('amount')}</th>
            <th class="sortable" data-sort="status">Status ${sortIndicator('status')}</th>
            <th>AI Action</th>
            <th class="num sortable" data-sort="vision">Vision ${sortIndicator('vision')}</th>
            <th class="sortable" data-sort="fraud">Fraud Risk ${sortIndicator('fraud')}</th>
            <th class="num"></th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map((r, idx) => {
              const pendingAge = formatPendingAge(r);
              return `
            <tr data-inspect-rma="${esc(r.id)}" data-row-idx="${idx}" class="${idx === state.adminSelectedIndex ? 'kb-selected' : ''}">
              <td class="mono" style="font-weight:600;">
                <span class="copy-inline">
                  <span>${esc(r.rmaCode)}</span>
                  ${renderCopyBtn(r.rmaCode, 'RMA code')}
                </span>
              </td>
              <td>
                <span class="cell-main">${esc(r.customerName)}</span>
                <span class="cell-sub">${esc(r.productName)} · <span class="mono sku-token">${esc(r.sku)}</span></span>
              </td>
              <td class="num mono" style="font-weight:600;">${formatMoney(r.refundAmount)}</td>
              <td>
                ${renderStatusInline(r.status)}
                ${pendingAge ? `<span class="cell-sub sla-age">${esc(pendingAge)}</span>` : ''}
              </td>
              <td>${renderRecommendedAction(r.aiRecommendedAction)}</td>
              <td class="num mono">${r.visionConfidenceScore}%</td>
              <td>${renderFraudScore(r.fraudRiskScore)}</td>
              <td class="num">
                <button type="button" class="btn btn-secondary btn-sm" data-inspect-btn="${esc(r.id)}" aria-label="Inspect ${esc(r.rmaCode)}">
                  Review
                </button>
              </td>
            </tr>
          `;
            })
            .join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (state.adminSortKey === key) {
          state.adminSortDir = state.adminSortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.adminSortKey = key;
          state.adminSortDir = key === 'status' ? 'asc' : 'desc';
        }
        renderAdminQueueTable();
      });
    });

    wrap.querySelectorAll('tr[data-inspect-rma]').forEach((tr) => {
      tr.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        state.adminSelectedIndex = Number(tr.dataset.rowIdx);
        openInspectionDrawer(tr.dataset.inspectRma);
      });
    });

    wrap.querySelectorAll('[data-inspect-btn]').forEach((btn) => {
      btn.addEventListener('click', () => openInspectionDrawer(btn.dataset.inspectBtn));
    });
  }

  async function openInspectionDrawer(rmaId) {
    const backdrop = document.getElementById('inspection-drawer-backdrop');
    const body = document.getElementById('drawer-body');
    backdrop.hidden = false;
    body.innerHTML = `<div class="skeleton-block"></div><div class="skeleton-block"></div>`;

    try {
      const rma = await Api.getAdminRmaDetail(rmaId);
      state.activeDrawerRma = rma;
      renderInspectionDrawer(rma);
    } catch {
      closeInspectionDrawer();
    }
  }

  function closeInspectionDrawer() {
    document.getElementById('inspection-drawer-backdrop').hidden = true;
    state.activeDrawerRma = null;
  }

  function renderInspectionDrawer(rma) {
    document.getElementById('drawer-rma-title').innerHTML = `
      <span class="copy-inline">
        <span>${esc(rma.rmaCode)}</span>
        ${renderCopyBtn(rma.rmaCode, 'RMA code')}
      </span>
    `;
    document.getElementById('drawer-rma-meta').textContent = `${rma.customerName} · ${rma.customerEmail} · ${rma.orderNumber}`;

    const gross = Number((rma.unitPrice * rma.quantity).toFixed(2));
    const canDecide = ['PENDING_REVIEW', 'REQUESTED', 'AI_AUTO_APPROVED', 'APPROVED'].includes(rma.status);

    const clausesHtml =
      (rma.citedPolicyClauses || []).length > 0
        ? `<ul class="policy-list">${rma.citedPolicyClauses.map((c) => `<li class="policy-item">${esc(c)}</li>`).join('')}</ul>`
        : `<p class="section-caption">No policy clauses cited.</p>`;

    const auditHtml = (rma.auditLogs || [])
      .map(
        (log) => `
      <li class="audit-row">
        <span class="audit-dot" aria-hidden="true"></span>
        <div>
          <div class="audit-head">
            <span class="audit-state">${log.fromStatus ? `${esc(log.fromStatus)} → ` : ''}${esc(log.toStatus)}</span>
            <span class="audit-time">${formatDateTime(log.timestamp)}</span>
          </div>
          <div class="audit-actor">${esc(log.actorType)} · ${esc(log.actorName)}</div>
          <p class="audit-msg">${esc(log.remarks)}</p>
        </div>
      </li>
    `
      )
      .join('');

    const body = document.getElementById('drawer-body');
    body.innerHTML = `
      <div class="rma-title-line">
        ${renderStatusInline(rma.status)}
        <span style="color:var(--ink-faint);">·</span>
        ${renderRecommendedAction(rma.aiRecommendedAction)}
        <span style="color:var(--ink-faint);">·</span>
        ${renderFraudScore(rma.fraudRiskScore)}
      </div>

      <!-- Side-by-Side Evidence -->
      <section class="drawer-section">
        <h3 class="drawer-heading">Visual evidence comparison</h3>
        <div class="evidence-grid">
          <div class="evidence-card">
            <div
              class="evidence-frame ${safeImageUrl(rma.proofImageUrl) ? 'is-zoomable' : ''}"
              ${safeImageUrl(rma.proofImageUrl) ? `data-lightbox-src="${esc(rma.proofImageUrl)}" data-lightbox-title="Customer Proof · ${esc(rma.rmaCode)}" data-lightbox-sub="${esc(humanReason(rma.reasonCode))}" tabindex="0" role="button" aria-label="Zoom customer proof photo"` : ''}
            >
              ${renderResilientImg(rma.proofImageUrl, `Customer proof for ${rma.rmaCode}`, 'No proof photo')}
              ${safeImageUrl(rma.proofImageUrl) ? '<span class="evidence-zoom-hint">Inspect full-res</span>' : ''}
            </div>
            <div class="evidence-caption">
              <strong>Customer proof (${esc(humanReason(rma.reasonCode))})</strong>
              <span>"${esc(rma.customerNotes)}"</span>
            </div>
          </div>
          <div class="evidence-card">
            <div
              class="evidence-frame ${safeImageUrl(rma.referenceImageUrl) ? 'is-zoomable' : ''}"
              ${safeImageUrl(rma.referenceImageUrl) ? `data-lightbox-src="${esc(rma.referenceImageUrl)}" data-lightbox-title="Catalog Reference · ${esc(rma.sku)}" data-lightbox-sub="${esc(rma.productName)}" tabindex="0" role="button" aria-label="Zoom catalog reference photo"` : ''}
            >
              ${renderResilientImg(rma.referenceImageUrl, `Catalog reference for ${rma.productName}`, rma.sku)}
              ${safeImageUrl(rma.referenceImageUrl) ? '<span class="evidence-zoom-hint">Inspect full-res</span>' : ''}
            </div>
            <div class="evidence-caption">
              <strong>Catalog reference · <span class="mono sku-token">${esc(rma.sku)}</span></strong>
              <span>${esc(rma.productName)} · Qty ${rma.quantity} @ ${formatMoney(rma.unitPrice)}</span>
            </div>
          </div>
          ${
            rma.warehouseInspection && rma.warehouseInspection.unboxingImageUrl
              ? `
          <div class="evidence-card">
            <div
              class="evidence-frame is-zoomable"
              data-lightbox-src="${esc(rma.warehouseInspection.unboxingImageUrl)}"
              data-lightbox-title="Dock Unboxing · ${esc(rma.rmaCode)}"
              data-lightbox-sub="${esc(rma.warehouseInspection.conditionGrade)}"
              tabindex="0"
              role="button"
              aria-label="Zoom warehouse unboxing photo"
            >
              ${renderResilientImg(rma.warehouseInspection.unboxingImageUrl, `Warehouse unboxing for ${rma.rmaCode}`, 'Unboxing')}
              <span class="evidence-zoom-hint">Inspect full-res</span>
            </div>
            <div class="evidence-caption">
              <strong>Dock unboxing (${esc(rma.warehouseInspection.conditionGrade)})</strong>
              <span>${esc(rma.warehouseInspection.inspectorNotes)}</span>
            </div>
          </div>
          `
              : ''
          }
        </div>
      </section>

      <!-- Multimodal AI Assessment -->
      <section class="drawer-section">
        <h3 class="drawer-heading">Multimodal AI assessment &amp; policy RAG</h3>
        <div class="metrics-inline-grid">
          <div class="metric-mini">
            <span class="metric-mini-label">Damage detected</span>
            <span class="metric-mini-val">${rma.visionDamageDetected ? 'Yes' : 'No'}</span>
          </div>
          <div class="metric-mini">
            <span class="metric-mini-label">Vision confidence</span>
            <span class="metric-mini-val">${rma.visionConfidenceScore}%</span>
          </div>
          <div class="metric-mini">
            <span class="metric-mini-label">Fraud risk score</span>
            <span class="metric-mini-val">${rma.fraudRiskScore} / 100</span>
          </div>
        </div>
        <p style="margin:0 0 8px;font-size:12.5px;color:var(--ink-secondary);"><strong style="color:var(--ink-primary);">Vision findings:</strong> ${esc(rma.visionFindings)}</p>
        <p style="margin:0 0 10px;font-size:12.5px;color:var(--ink-secondary);"><strong style="color:var(--ink-primary);">Summary:</strong> ${esc(rma.aiReasoningSummary)}</p>
        ${
          Array.isArray(rma.fraudSignals) && rma.fraudSignals.length > 0
            ? `<div style="margin-bottom:10px;"><div style="font-size:11.5px;font-weight:600;color:var(--ink-primary);margin-bottom:4px;">Explainable Fraud &amp; Risk Signals</div>${renderFraudSignalsHtml(rma.fraudSignals)}</div>`
            : ''
        }
        <div style="font-size:11.5px;font-weight:600;color:var(--ink-primary);">Cited policy clauses</div>
        ${clausesHtml}
      </section>

      <!-- Human-in-the-Loop Decision Controls -->
      <section class="drawer-section">
        <h3 class="drawer-heading">Agent decision</h3>
        ${
          !canDecide
            ? `<p class="section-caption" style="margin:0 0 10px;">Status is <span class="mono">${esc(rma.status)}</span>. Submitting tests the HTTP 409 state transition guard.</p>`
            : ''
        }
        <form id="admin-decision-form" class="form-stack">
          <div class="choice-grid-2">
            <label class="choice-card">
              <input type="radio" name="decision" value="APPROVED" ${rma.aiRecommendedAction !== 'REJECT' ? 'checked' : ''} />
              <span>Approve return</span>
            </label>
            <label class="choice-card">
              <input type="radio" name="decision" value="REJECTED" ${rma.aiRecommendedAction === 'REJECT' ? 'checked' : ''} />
              <span>Reject claim</span>
            </label>
          </div>

          <div class="field-grid-2">
            <div class="field">
              <label for="decide-resolution">Resolution type</label>
              <select id="decide-resolution" name="resolutionType">
                <option value="FULL_REFUND" ${rma.resolutionType === 'FULL_REFUND' ? 'selected' : ''}>Full refund</option>
                <option value="PARTIAL_REFUND" ${rma.resolutionType === 'PARTIAL_REFUND' ? 'selected' : ''}>Partial refund</option>
                <option value="REPLACEMENT" ${rma.resolutionType === 'REPLACEMENT' ? 'selected' : ''}>Replacement</option>
                <option value="STORE_CREDIT" ${rma.resolutionType === 'STORE_CREDIT' ? 'selected' : ''}>Store credit</option>
              </select>
            </div>
            <div class="field">
              <label for="decide-fee">Restocking fee (₹ of ${formatMoney(gross)})</label>
              <input type="number" id="decide-fee" name="restockingFee" min="0" max="${gross}" step="0.01" value="${Number(rma.restockingFee || 0).toFixed(2)}" class="mono" />
            </div>
          </div>

          <div class="field">
            <label for="decide-refund">Calculated net refund (₹)</label>
            <input type="number" id="decide-refund" name="refundAmount" min="0" max="${gross}" step="0.01" value="${Number(rma.refundAmount || 0).toFixed(2)}" class="mono" readonly />
            <span class="section-caption mono" id="decide-gst-split"></span>
          </div>

          <div class="field">
            <label for="decide-remarks">Audit remarks</label>
            <textarea id="decide-remarks" name="remarks" rows="2" placeholder="Note policy rationale or override justification..."></textarea>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn btn-secondary" id="btn-drawer-cancel">Close</button>
            <button type="submit" class="btn btn-primary" id="btn-submit-decision">Commit decision</button>
          </div>
        </form>
      </section>

      <!-- Audit Trail Timeline -->
      <section class="drawer-section">
        <h3 class="drawer-heading">Audit trail (rma_audit_logs)</h3>
        <ol class="audit-timeline">${auditHtml}</ol>
      </section>
    `;

    const feeInput = document.getElementById('decide-fee');
    const refundInput = document.getElementById('decide-refund');
    const gstSplitEl = document.getElementById('decide-gst-split');
    const decisionRadios = body.querySelectorAll('input[name="decision"]');

    function recalcRefund() {
      const selected = body.querySelector('input[name="decision"]:checked')?.value || 'APPROVED';
      if (selected === 'REJECTED') {
        refundInput.value = '0.00';
        if (gstSplitEl) gstSplitEl.textContent = 'Claim rejected · ₹0.00 credit memo';
        return;
      }
      const fee = Math.max(0, Math.min(gross, Number(feeInput.value || 0)));
      const net = Math.max(0, gross - fee);
      refundInput.value = net.toFixed(2);
      if (gstSplitEl) {
        const split = getGstBreakdown(net);
        gstSplitEl.textContent = `Incl. 18% GST · Base ${formatMoney(split.base)} + Tax ${formatMoney(split.gst)}`;
      }
    }

    feeInput.addEventListener('input', recalcRefund);
    decisionRadios.forEach((r) => r.addEventListener('change', recalcRefund));
    recalcRefund();

    document.getElementById('btn-drawer-cancel').addEventListener('click', closeInspectionDrawer);
    document.getElementById('admin-decision-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const decision = body.querySelector('input[name="decision"]:checked')?.value || 'APPROVED';
      const resolutionType = document.getElementById('decide-resolution').value;
      const restockingFee = Number(feeInput.value || 0);
      const refundAmount = Number(refundInput.value || 0);
      const remarks = document.getElementById('decide-remarks').value.trim();

      const submitBtn = document.getElementById('btn-submit-decision');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';

      try {
        const updated = await Api.decideAdminRma(rma.id, {
          decision,
          resolutionType,
          restockingFee,
          refundAmount,
          remarks,
        });
        state.activeDrawerRma = updated;
        showToast(`${updated.rmaCode} updated to ${humanStatus(updated.status)}`, 'success');
        renderInspectionDrawer(updated);
        await loadAdminPortal();
      } catch {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Commit decision';
      }
    });
  }

  // ============================================================================
  // PORTAL C: WAREHOUSE OPERATIONS PORTAL
  // ============================================================================

  async function loadWarehousePortal() {
    try {
      const [inbound, notifRes] = await Promise.all([
        Api.getWarehouseInboundList(),
        Api.getNotifications().catch(() => ({ unreadCount: 0, notifications: [] })),
      ]);
      state.warehouseInbound = Array.isArray(inbound) ? inbound : [];
      state.notifications = Array.isArray(notifRes?.notifications) ? notifRes.notifications : [];
      state.unreadNotifications = Number(notifRes?.unreadCount || 0);
      updateShellChrome();
      renderWarehousePortal();
    } catch {
      document.getElementById('portal-root').innerHTML = `
        <div class="empty-state">
          <h3>Unable to load warehouse portal</h3>
          <p>Switch to Warehouse Ops in the sidebar to access dock receiving.</p>
        </div>
      `;
    }
  }

  function renderWarehousePortal() {
    const root = document.getElementById('portal-root');
    const chipsHtml =
      state.warehouseInbound.length > 0
        ? state.warehouseInbound
            .map(
              (item) => `
          <button type="button" class="inbound-btn" data-scan-chip="${esc(item.rmaCode)}">
            <span>${esc(item.rmaCode)}</span>
            <span class="inbound-btn-status">${esc(humanStatus(item.status))}</span>
          </button>
        `
            )
            .join('')
        : `<span class="inbound-label">No pending inbound packages.</span>`;

    root.innerHTML = `
      <div class="page-header">
        <h1 class="page-title">Dock Receiving &amp; Inspection</h1>
        <div class="page-meta-inline" style="gap:10px;">
          ${renderAiEngineBadge()}
          <span class="mono">Whitefield Logistics Park, Bengaluru · Gate 4B</span>
        </div>
      </div>

      <!-- Barcode / RMA Scanner Bar -->
      <section class="scanner-bar" aria-label="Dock Barcode Scanner">
        <form id="warehouse-lookup-form" class="scanner-form">
          <div class="scanner-input-wrap">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="12" x2="17" y2="12"/></svg>
            <input
              type="text"
              id="warehouse-scan-input"
              class="scanner-input"
              placeholder="Scan QR or enter RMA-2026-XXXXX"
              value="${esc(state.warehouseScanned ? state.warehouseScanned.rmaCode : '')}"
              autocomplete="off"
              aria-label="Scan QR or Enter RMA code"
            />
          </div>
          <button type="submit" class="btn btn-primary" id="btn-warehouse-lookup">Lookup package</button>
        </form>
        <div class="inbound-row">
          <span class="inbound-label">Inbound queue:</span>
          ${chipsHtml}
        </div>
      </section>

      <div id="warehouse-workstation-slot"></div>
    `;

    const scanInput = document.getElementById('warehouse-scan-input');
    if (scanInput && !state.warehouseScanned) scanInput.focus();

    document.getElementById('warehouse-lookup-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const code = scanInput.value.trim();
      if (!code) {
        showToast('Scan or enter an RMA code (e.g. RMA-2026-84920).', 'warning');
        return;
      }
      lookupWarehouseCode(code);
    });

    root.querySelectorAll('[data-scan-chip]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const code = chip.dataset.scanChip;
        scanInput.value = code;
        lookupWarehouseCode(code);
      });
    });

    renderWarehouseWorkstation();
  }

  async function lookupWarehouseCode(code) {
    const slot = document.getElementById('warehouse-workstation-slot');
    if (slot) slot.innerHTML = `<div class="skeleton-block"></div>`;

    state.warehouseAiSuggestion = null;
    state.warehouseLastConfirm = null;

    try {
      const data = await Api.lookupWarehouseRma(code);
      state.warehouseScanned = data.rma;
      state.warehouseInventory = data.inventory;
      renderWarehouseWorkstation();
    } catch {
      state.warehouseScanned = null;
      state.warehouseInventory = null;
      renderWarehouseWorkstation();
    }
  }

  function renderWarehouseWorkstation() {
    const slot = document.getElementById('warehouse-workstation-slot');
    if (!slot) return;

    const rma = state.warehouseScanned;
    const inv = state.warehouseInventory;

    if (!rma) {
      slot.innerHTML = `
        <div class="empty-state">
          <h3>Ready for dock scan</h3>
          <p>Scan an inbound QR packing slip or select an active RMA above to open the receiving workstation.</p>
        </div>
      `;
      return;
    }

    const canReceive = ['APPROVED', 'AI_AUTO_APPROVED', 'IN_TRANSIT'].includes(rma.status);
    const canInspect = ['RECEIVED', 'INSPECTED'].includes(rma.status);
    const isResolved = rma.status === 'RESOLVED';

    const confirmBannerHtml =
      state.warehouseLastConfirm && state.warehouseLastConfirm.rmaCode === rma.rmaCode
        ? `
        <div class="inventory-confirm-banner" role="status">
          <h3>Inspection committed atomically</h3>
          <div style="font-size:12.5px;">
            <span class="mono">${esc(rma.rmaCode)}</span> resolved ·
            <span class="mono">${esc(rma.sku)}</span> inventory updated (<strong class="mono">${esc(state.warehouseLastConfirm.deltaLabel)}</strong>).
          </div>
        </div>
      `
        : '';

    const copilotBoxHtml = state.warehouseAiSuggestion
      ? `
        <div class="copilot-box">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px;">
            <strong>Warehouse AI Co-Pilot</strong>
            <span class="mono" style="font-size:11px;color:var(--ink-muted);">${state.warehouseAiSuggestion.confidence}% confidence</span>
          </div>
          <div style="margin-bottom:4px;">Suggested: <span class="mono">${esc(state.warehouseAiSuggestion.suggestedConditionGrade)}</span> → <span class="mono">${esc(state.warehouseAiSuggestion.suggestedDisposition)}</span></div>
          <div style="margin-bottom:4px;color:var(--ink-secondary);"><strong>Vendor claim:</strong> ${esc(state.warehouseAiSuggestion.vendorClaimSummary)}</div>
          <div style="font-size:11.5px;color:var(--ink-muted);">${esc(state.warehouseAiSuggestion.reasoning)}</div>
        </div>
      `
      : '';

    const suggestedGrade = state.warehouseAiSuggestion
      ? state.warehouseAiSuggestion.suggestedConditionGrade
      : rma.warehouseInspection?.conditionGrade || 'GRADE_B_OPEN_BOX';
    const suggestedDisp = state.warehouseAiSuggestion
      ? state.warehouseAiSuggestion.suggestedDisposition
      : rma.warehouseInspection?.disposition || 'MOVE_TO_REFURB';

    slot.innerHTML = `
      ${confirmBannerHtml}
      <div class="workstation-grid">
        <!-- Left: Package Manifest & Live Inventory -->
        <div class="surface surface-pad">
          <div class="rma-title-line" style="margin-bottom:12px;">
            <span class="copy-inline">
              <span class="rma-code">${esc(rma.rmaCode)}</span>
              ${renderCopyBtn(rma.rmaCode, 'RMA code')}
            </span>
            ${renderStatusInline(rma.status)}
          </div>
          <div class="wh-evidence-pair">
            <div class="wh-evidence-slot">
              <span class="wh-evidence-label">Customer proof</span>
              <div
                class="evidence-frame ${safeImageUrl(rma.proofImageUrl) ? 'is-zoomable' : ''}"
                ${safeImageUrl(rma.proofImageUrl) ? `data-lightbox-src="${esc(rma.proofImageUrl)}" data-lightbox-title="Customer Proof · ${esc(rma.rmaCode)}" data-lightbox-sub="${esc(humanReason(rma.reasonCode))}" tabindex="0" role="button" aria-label="Zoom customer proof photo"` : ''}
                style="border-radius:6px;border:1px solid var(--border-hairline);"
              >
                ${renderResilientImg(rma.proofImageUrl, `Customer proof for ${rma.rmaCode}`, 'No proof photo')}
                ${safeImageUrl(rma.proofImageUrl) ? '<span class="evidence-zoom-hint">Inspect</span>' : ''}
              </div>
            </div>
            <div class="wh-evidence-slot">
              <span class="wh-evidence-label">Catalog reference</span>
              <div
                class="evidence-frame ${safeImageUrl(rma.referenceImageUrl) ? 'is-zoomable' : ''}"
                ${safeImageUrl(rma.referenceImageUrl) ? `data-lightbox-src="${esc(rma.referenceImageUrl)}" data-lightbox-title="Manifest Reference · ${esc(rma.sku)}" data-lightbox-sub="${esc(rma.productName)}" tabindex="0" role="button" aria-label="Zoom product reference photo"` : ''}
                style="border-radius:6px;border:1px solid var(--border-hairline);"
              >
                ${renderResilientImg(rma.referenceImageUrl, rma.productName, rma.sku)}
                ${safeImageUrl(rma.referenceImageUrl) ? '<span class="evidence-zoom-hint">Inspect</span>' : ''}
              </div>
            </div>
          </div>
          <div style="font-size:14px;font-weight:600;color:var(--ink-primary);">${esc(rma.productName)}</div>
          <div class="item-sub" style="margin-bottom:12px;">
            <span class="mono sku-token">${esc(rma.sku)}</span>
            <span>·</span>
            <span>Qty ${rma.quantity}</span>
          </div>
          <div class="callout-subtle">
            <strong style="display:block;color:var(--ink-primary);margin-bottom:2px;">Customer notes (${esc(humanReason(rma.reasonCode))})</strong>
            ${esc(rma.customerNotes)}
          </div>

          <div class="inv-strip" aria-label="Live SKU Inventory Balances">
            <div class="inv-cell">
              <span class="inv-label">sellable_stock</span>
              <span class="inv-val tabular" id="inv-sellable">${inv ? inv.sellable_stock : 0}</span>
            </div>
            <div class="inv-cell">
              <span class="inv-label">refurb_stock</span>
              <span class="inv-val tabular" id="inv-refurb">${inv ? inv.refurb_stock : 0}</span>
            </div>
            <div class="inv-cell">
              <span class="inv-label">scrap_count</span>
              <span class="inv-val tabular" id="inv-scrap">${inv ? inv.scrap_count : 0}</span>
            </div>
          </div>
        </div>

        <!-- Right: Step 1 Check-In & Step 2 Physical Inspection -->
        <div class="surface surface-pad">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:16px;margin-bottom:18px;border-bottom:1px solid var(--border-hairline);flex-wrap:wrap;">
            <div>
              <h3 class="section-heading">1. Dock check-in</h3>
              <div class="section-caption">Confirm physical arrival at Gate 4B before inspection.</div>
            </div>
            ${
              canReceive
                ? `<button type="button" class="btn btn-primary" id="btn-mark-received">Mark package received at dock</button>`
                : renderStatusInline(rma.status)
            }
          </div>

          <div>
            <h3 class="section-heading" style="margin-bottom:2px;">2. Physical inspection &amp; inventory disposition</h3>
            <div class="section-caption" style="margin-bottom:14px;">Grade unit condition, consult AI Co-Pilot, and update stock atomically.</div>

            ${
              isResolved && rma.warehouseInspection
                ? `
                <div class="callout-subtle">
                  <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px;">
                    <strong style="color:var(--ink-primary);">Inspection completed</strong>
                    <span class="mono">${esc(rma.warehouseInspection.conditionGrade)} → ${esc(rma.warehouseInspection.disposition)}</span>
                  </div>
                  <div style="margin-bottom:4px;">Inspector: ${esc(rma.warehouseInspection.inspectorName)} · Serial verified: ${rma.warehouseInspection.serialNumberVerified ? 'Yes' : 'No'}</div>
                  <div style="margin-bottom:4px;">Notes: ${esc(rma.warehouseInspection.inspectorNotes)}</div>
                  <div>Stock delta: <strong class="mono">${esc(rma.warehouseInspection.inventoryDelta?.label || 'Recorded')}</strong></div>
                </div>
              `
                : `
                <form id="warehouse-inspect-form" class="form-stack">
                  <div class="field">
                    <label for="wh-inspector-notes">Inspector notes</label>
                    <textarea id="wh-inspector-notes" rows="3" placeholder="Document serial match, physical damage, packaging state, and included accessories...">${esc(
                      document.getElementById('wh-inspector-notes')?.value || ''
                    )}</textarea>
                  </div>

                  <div class="field">
                    <label for="wh-unboxing-image">Unboxing photo <span style="font-weight:400;color:var(--ink-muted);">(optional, sent to Multimodal Co-Pilot)</span></label>
                    <input type="file" id="wh-unboxing-image" accept="image/jpeg,image/png,image/webp" />
                  </div>

                  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-secondary btn-sm" id="btn-ask-copilot">
                      Ask Warehouse AI Co-Pilot
                    </button>
                    <span class="section-caption">Suggests condition grade, disposition, and vendor claim summary</span>
                  </div>

                  <div id="wh-copilot-slot">${copilotBoxHtml}</div>

                  <div class="field-grid-2">
                    <div class="field">
                      <label for="wh-condition-grade">Condition grade</label>
                      <select id="wh-condition-grade" name="conditionGrade">
                        <option value="GRADE_A_NEW" ${suggestedGrade === 'GRADE_A_NEW' ? 'selected' : ''}>GRADE_A_NEW — Factory sealed / New</option>
                        <option value="GRADE_B_OPEN_BOX" ${suggestedGrade === 'GRADE_B_OPEN_BOX' ? 'selected' : ''}>GRADE_B_OPEN_BOX — Open box / Light wear</option>
                        <option value="GRADE_C_DEFECTIVE" ${suggestedGrade === 'GRADE_C_DEFECTIVE' ? 'selected' : ''}>GRADE_C_DEFECTIVE — Defective / Damaged</option>
                        <option value="GRADE_F_FRAUD_WRONG_ITEM" ${suggestedGrade === 'GRADE_F_FRAUD_WRONG_ITEM' ? 'selected' : ''}>GRADE_F_FRAUD_WRONG_ITEM — Fraud / Wrong item</option>
                      </select>
                    </div>
                    <div class="field" style="justify-content:flex-end;">
                      <label class="check-row" for="wh-serial-verified">
                        <input type="checkbox" id="wh-serial-verified" name="serialNumberVerified" checked />
                        <span>Serial number verified</span>
                      </label>
                    </div>
                  </div>

                  <div class="field">
                    <label>Inventory disposition</label>
                    <div class="disposition-grid">
                      <label class="disposition-card">
                        <span class="disposition-head">
                          <input type="radio" name="disposition" value="RESTOCK_SELLABLE" ${suggestedDisp === 'RESTOCK_SELLABLE' ? 'checked' : ''} />
                          <span>Restock sellable</span>
                        </span>
                        <span class="disposition-sub">sellable_stock +${rma.quantity}</span>
                      </label>
                      <label class="disposition-card">
                        <span class="disposition-head">
                          <input type="radio" name="disposition" value="MOVE_TO_REFURB" ${suggestedDisp === 'MOVE_TO_REFURB' ? 'checked' : ''} />
                          <span>Move to refurb</span>
                        </span>
                        <span class="disposition-sub">refurb_stock +${rma.quantity}</span>
                      </label>
                      <label class="disposition-card">
                        <span class="disposition-head">
                          <input type="radio" name="disposition" value="SCRAP_WRITE_OFF" ${suggestedDisp === 'SCRAP_WRITE_OFF' ? 'checked' : ''} />
                          <span>Scrap write-off</span>
                        </span>
                        <span class="disposition-sub">scrap_count +${rma.quantity}</span>
                      </label>
                      <label class="disposition-card">
                        <span class="disposition-head">
                          <input type="radio" name="disposition" value="REJECT_RETURN_TO_SENDER" ${suggestedDisp === 'REJECT_RETURN_TO_SENDER' ? 'checked' : ''} />
                          <span>Return to sender</span>
                        </span>
                        <span class="disposition-sub">No stock change</span>
                      </label>
                    </div>
                  </div>

                  <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding-top:12px;border-top:1px solid var(--border-hairline);flex-wrap:wrap;">
                    <span class="section-caption">${
                      !canInspect ? 'Complete Step 1 dock check-in above to unlock Step 2.' : 'Transitions RMA to RESOLVED atomically.'
                    }</span>
                    <button type="submit" class="btn btn-primary" id="btn-complete-inspection" ${!canInspect ? 'disabled' : ''}>
                      Complete inspection &amp; update inventory
                    </button>
                  </div>
                </form>
              `
            }
          </div>
        </div>
      </div>
    `;

    const receiveBtn = document.getElementById('btn-mark-received');
    if (receiveBtn) {
      receiveBtn.addEventListener('click', async () => {
        receiveBtn.disabled = true;
        receiveBtn.textContent = 'Checking in...';
        try {
          const res = await Api.receiveWarehousePackage(rma.id);
          state.warehouseScanned = res.rma;
          state.warehouseInventory = res.inventory;
          state.warehouseInbound = await Api.getWarehouseInboundList();
          updateShellChrome();
          showToast(`${res.rma.rmaCode} checked in at Dock Gate 4B`, 'success');
          renderWarehousePortal();
        } catch {
          receiveBtn.disabled = false;
          receiveBtn.textContent = 'Mark package received at dock';
        }
      });
    }

    const copilotBtn = document.getElementById('btn-ask-copilot');
    if (copilotBtn) {
      copilotBtn.addEventListener('click', async () => {
        const notesEl = document.getElementById('wh-inspector-notes');
        const notes = notesEl ? notesEl.value.trim() : '';
        if (!notes) {
          showToast('Enter inspection notes before consulting AI Co-Pilot.', 'warning');
          if (notesEl) notesEl.focus();
          return;
        }
        const orig = copilotBtn.textContent;
        copilotBtn.disabled = true;
        copilotBtn.textContent = 'Analyzing notes...';
        try {
          const unboxingInput = document.getElementById('wh-unboxing-image');
          const unboxingFile = unboxingInput && unboxingInput.files && unboxingInput.files[0] ? unboxingInput.files[0] : null;
          if (unboxingFile) {
            const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
            if (!allowedTypes.includes(unboxingFile.type)) {
              showToast('Unboxing photo must be JPEG, PNG, or WEBP.', 'warning');
              return;
            }
            if (unboxingFile.size > 5 * 1024 * 1024) {
              showToast('Unboxing photo must be 5 MB or smaller.', 'warning');
              return;
            }
          }
          const suggestion = await Api.askWarehouseAiCopilot(rma.id, notes, unboxingFile);
          state.warehouseAiSuggestion = suggestion;
          state.warehouseUnboxingUrl = suggestion.unboxingImageUrl || null;
          const gradeSelect = document.getElementById('wh-condition-grade');
          if (gradeSelect) gradeSelect.value = suggestion.suggestedConditionGrade;
          const dispRadio = slot.querySelector(`input[name="disposition"][value="${suggestion.suggestedDisposition}"]`);
          if (dispRadio) dispRadio.checked = true;
          const copilotSlot = document.getElementById('wh-copilot-slot');
          if (copilotSlot) {
            copilotSlot.innerHTML = `
              <div class="copilot-box">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px;">
                  <strong>Warehouse AI Co-Pilot</strong>
                  <span class="mono" style="font-size:11px;color:var(--ink-muted);">${suggestion.confidence}% confidence</span>
                </div>
                <div style="margin-bottom:4px;">Suggested: <span class="mono">${esc(suggestion.suggestedConditionGrade)}</span> → <span class="mono">${esc(suggestion.suggestedDisposition)}</span></div>
                <div style="margin-bottom:4px;color:var(--ink-secondary);"><strong>Vendor claim:</strong> ${esc(suggestion.vendorClaimSummary)}</div>
                <div style="font-size:11.5px;color:var(--ink-muted);">${esc(suggestion.reasoning)}</div>
              </div>
            `;
          }
          showToast(`Suggested ${suggestion.suggestedConditionGrade} · ${suggestion.suggestedDisposition}`, 'success');
        } catch {
          // handled by api.js
        } finally {
          copilotBtn.disabled = false;
          copilotBtn.textContent = orig;
        }
      });
    }

    const inspectForm = document.getElementById('warehouse-inspect-form');
    if (inspectForm) {
      inspectForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const inspectorNotes = document.getElementById('wh-inspector-notes').value.trim();
        const conditionGrade = document.getElementById('wh-condition-grade').value;
        const serialNumberVerified = document.getElementById('wh-serial-verified').checked;
        const disposition = inspectForm.querySelector('input[name="disposition"]:checked')?.value || 'MOVE_TO_REFURB';
        const vendorClaimSummary = state.warehouseAiSuggestion?.vendorClaimSummary || '';

        const submitBtn = document.getElementById('btn-complete-inspection');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Committing...';

        try {
          const res = await Api.completeWarehouseInspection(rma.id, {
            inspectorNotes,
            conditionGrade,
            serialNumberVerified,
            disposition,
            vendorClaimSummary,
            unboxingImageUrl: state.warehouseUnboxingUrl || undefined,
          });
          state.warehouseUnboxingUrl = null;
          state.warehouseScanned = res.rma;
          state.warehouseInventory = res.updatedInventory;
          state.warehouseLastConfirm = {
            rmaCode: res.rma.rmaCode,
            deltaLabel: res.inventoryDelta.label,
          };
          state.warehouseInbound = await Api.getWarehouseInboundList();
          updateShellChrome();
          showToast(`Resolved ${res.rma.rmaCode} (${res.inventoryDelta.label})`, 'success');
          renderWarehousePortal();
        } catch {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Complete inspection & update inventory';
        }
      });
    }
  }

  // ============================================================================
  // Auth Modal Controls
  // ============================================================================

  function renderQuickLoginPanel() {
    const host = document.getElementById('auth-quick-login');
    if (!host) return;
    if (!state.workspaceSwitchEnabled || !Array.isArray(state.workspaces) || state.workspaces.length === 0) {
      host.innerHTML = '';
      host.hidden = true;
      return;
    }
    host.hidden = false;
    const accounts = state.workspaces;

    host.innerHTML = `
      <div class="demo-quick-head">
        <span class="demo-quick-title">Sandbox Workspace Quick-Switch</span>
      </div>
      <div class="demo-quick-list">
        ${accounts
          .map(
            (acc) => `
          <button type="button" class="demo-account-btn" data-quick-user-id="${esc(acc.id)}" data-quick-email="${esc(acc.email)}">
            <span class="demo-account-avatar role-${esc(String(acc.role || '').toLowerCase())}">${esc(acc.initials || 'IR')}</span>
            <span class="demo-account-meta">
              <span class="demo-account-top">
                <strong>${esc(acc.fullName)}</strong>
                <span class="demo-role-tag role-${esc(String(acc.role || '').toLowerCase())}">${esc(acc.roleLabel || acc.role)}</span>
              </span>
              <span class="demo-account-email mono">${esc(acc.email)}</span>
              <span class="demo-account-sub">${esc(acc.subtitle || '')}</span>
            </span>
            <span class="demo-account-action">Switch &rarr;</span>
          </button>
        `
          )
          .join('')}
      </div>
    `;
  }

  async function ensureBootstrapLoaded() {
    if (state.aiEngine) return;
    try {
      const boot = await Api.getBootstrap();
      if (boot) {
        if (Array.isArray(boot.workspaces)) state.workspaces = boot.workspaces;
        state.workspaceSwitchEnabled = Boolean(boot.workspaceSwitchEnabled);
        if (boot.aiEngine) state.aiEngine = boot.aiEngine;
      }
    } catch {
      // Fallback defaults will be used if offline
    }
  }

  function openAuthModal() {
    document.getElementById('auth-modal-backdrop').hidden = false;
    setAuthTab('login');
    renderQuickLoginPanel();
    ensureBootstrapLoaded().then(() => {
      if (!document.getElementById('auth-modal-backdrop').hidden) {
        renderQuickLoginPanel();
      }
    });
    document.getElementById('login-email').focus();
  }

  function closeAuthModal() {
    document.getElementById('auth-modal-backdrop').hidden = true;
  }

  function setAuthTab(mode) {
    const isLogin = mode === 'login';
    document.getElementById('auth-login-form').hidden = !isLogin;
    document.getElementById('auth-register-form').hidden = isLogin;
    document.getElementById('tab-auth-login').classList.toggle('active', isLogin);
    document.getElementById('tab-auth-login').setAttribute('aria-selected', isLogin ? 'true' : 'false');
    document.getElementById('tab-auth-register').classList.toggle('active', !isLogin);
    document.getElementById('tab-auth-register').setAttribute('aria-selected', !isLogin ? 'true' : 'false');
    document.getElementById('auth-modal-title').textContent = isLogin
      ? 'Sign in to IntelliReturn'
      : 'Create account';
  }

  // ============================================================================
  // Event Wiring & Initialization
  // ============================================================================

  function bindStaticEvents() {
    document.getElementById('btn-close-pdp')?.addEventListener('click', closeProductDetail);
    document.getElementById('product-detail-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'product-detail-backdrop') closeProductDetail();
    });
    document.getElementById('btn-close-cart-drawer')?.addEventListener('click', closeCartDrawer);
    document.getElementById('cart-drawer-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'cart-drawer-backdrop') closeCartDrawer();
    });
    document.getElementById('btn-close-checkout')?.addEventListener('click', closeCheckoutModal);
    document.getElementById('checkout-modal-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'checkout-modal-backdrop') closeCheckoutModal();
    });

    document.getElementById('btn-open-sidebar').addEventListener('click', openMobileSidebar);
    document.getElementById('btn-close-sidebar').addEventListener('click', closeMobileSidebar);
    document.getElementById('sidebar-scrim').addEventListener('click', closeMobileSidebar);

    document.getElementById('sidebar-nav').addEventListener('click', (e) => {
      const custBtn = e.target.closest('[data-cust-tab]');
      if (custBtn) {
        state.customerTab = custBtn.dataset.custTab;
        updateShellChrome();
        renderCustomerPortal();
        closeMobileSidebar();
        return;
      }
      const filterBtn = e.target.closest('[data-side-filter]');
      if (filterBtn) {
        applyAdminFilter(filterBtn.dataset.sideFilter);
        closeMobileSidebar();
      }
    });

    document.getElementById('brand-home-link').addEventListener('click', (e) => {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    document.getElementById('btn-open-auth').addEventListener('click', openAuthModal);
    document.getElementById('btn-logout').addEventListener('click', () => {
      Api.clearSession();
      state.user = null;
      loadUserScopedPreferences();
      closeInspectionDrawer();
      closeRmaModal();
      closeMobileSidebar();
      showToast('Signed out.', 'info');
      routeActivePortal();
    });

    document.getElementById('btn-close-auth-modal').addEventListener('click', closeAuthModal);
    document.querySelectorAll('[data-close-auth]').forEach((b) => b.addEventListener('click', closeAuthModal));
    document.getElementById('tab-auth-login').addEventListener('click', () => setAuthTab('login'));
    document.getElementById('tab-auth-register').addEventListener('click', () => setAuthTab('register'));

    const regEmailInput = document.getElementById('reg-email');
    const regDetectedRole = document.getElementById('reg-detected-role');
    function updateDetectedRolePreview(emailVal) {
      if (!regDetectedRole) return;
      const domain = String(emailVal || '').trim().toLowerCase().split('@')[1] || '';
      if (domain.startsWith('support.intellireturn') || domain.startsWith('warehouse.intellireturn')) {
        regDetectedRole.innerHTML = '<span style="color:#DC2626;">Staff domains cannot be self-registered.</span>';
      } else {
        regDetectedRole.innerHTML = 'Customer Portal (<code class="mono">CUSTOMER</code>)';
      }
    }
    if (regEmailInput) {
      regEmailInput.addEventListener('input', () => updateDetectedRolePreview(regEmailInput.value));
    }

    async function completeAuthSuccess(res, toastMsg) {
      Api.setSession(res.token, res.user);
      state.user = res.user;
      loadUserScopedPreferences();
      closeAuthModal();
      showToast(toastMsg, 'success');
      if (res.user.role === 'CUSTOMER' && Array.isArray(state.pendingOrderItems) && state.pendingOrderItems.length > 0) {
        const pending = state.pendingOrderItems;
        state.pendingOrderItems = null;
        await checkoutCartItems(pending);
      } else {
        await ensureBootstrapLoaded();
    await routeActivePortal();
      }
    }

    document.getElementById('auth-login-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;
      if (!email || !password) {
        showToast('Enter both email and password.', 'warning');
        return;
      }
      const btn = document.getElementById('btn-submit-login');
      btn.disabled = true;
      try {
        const res = await Api.login(email, password);
        await completeAuthSuccess(res, `Signed in as ${res.user.fullName} (${res.user.role})`);
      } catch {
        // handled by api.js
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('auth-quick-login')?.addEventListener('click', async (ev) => {
      const card = ev.target.closest('[data-quick-user-id]');
      if (!card || !state.workspaceSwitchEnabled) return;
      const userId = card.dataset.quickUserId;
      if (!userId) return;

      const allCards = document.querySelectorAll('#auth-quick-login .demo-account-btn');
      allCards.forEach((b) => { b.disabled = true; });
      card.classList.add('is-loading');
      try {
        const res = await Api.switchWorkspace({ userId });
        await completeAuthSuccess(res, `Switched to ${res.user.fullName} (${res.user.role})`);
      } catch {
        // handled by api.js
      } finally {
        allCards.forEach((b) => { b.disabled = false; });
        card.classList.remove('is-loading');
      }
    });

    document.getElementById('auth-register-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fullName = document.getElementById('reg-name').value.trim();
      const email = document.getElementById('reg-email').value.trim();
      const password = document.getElementById('reg-password').value;
      if (!fullName || !email || password.length < 6) {
        showToast('Provide full name, valid email, and password (min 6 characters).', 'warning');
        return;
      }
      const btn = document.getElementById('btn-submit-register');
      btn.disabled = true;
      try {
        const res = await Api.register(fullName, email, password);
        await completeAuthSuccess(res, `Account created for ${res.user.fullName} (${res.user.role})`);
      } catch {
        // handled by api.js
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('btn-close-rma-modal').addEventListener('click', closeRmaModal);
    document.getElementById('btn-cancel-rma').addEventListener('click', closeRmaModal);
    document.getElementById('rma-request-form').addEventListener('submit', submitReturnRequest);

    const dropzone = document.getElementById('rma-dropzone');
    const photoInput = document.getElementById('rma-photo-input');
    dropzone.addEventListener('click', (e) => {
      if (e.target.closest('#btn-remove-photo')) return;
      photoInput.click();
    });
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        photoInput.click();
      }
    });
    photoInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) handleSelectedPhoto(e.target.files[0]);
    });
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('drag-over');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('drag-over');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleSelectedPhoto(e.dataTransfer.files[0]);
      }
    });
    document.getElementById('btn-remove-photo').addEventListener('click', (e) => {
      e.stopPropagation();
      resetPhotoDropzone();
    });

    document.getElementById('btn-close-drawer').addEventListener('click', closeInspectionDrawer);
    document.getElementById('inspection-drawer-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'inspection-drawer-backdrop') closeInspectionDrawer();
    });

    // Global click-to-copy & evidence lightbox triggers
    document.addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) {
        e.stopPropagation();
        const text = copyBtn.dataset.copy;
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          // fallback copy
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        const origHtml = copyBtn.innerHTML;
        copyBtn.classList.add('copied');
        copyBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
        showToast(`Copied ${text}`, 'info');
        window.setTimeout(() => {
          copyBtn.classList.remove('copied');
          copyBtn.innerHTML = origHtml;
        }, 1500);
        return;
      }

      const zoomTarget = e.target.closest('[data-lightbox-src]');
      if (zoomTarget) {
        openLightbox(
          zoomTarget.dataset.lightboxSrc,
          zoomTarget.dataset.lightboxTitle,
          zoomTarget.dataset.lightboxSub
        );
      }
    });

    // Lightbox wiring
    document.getElementById('btn-close-lightbox').addEventListener('click', closeLightbox);
    document.getElementById('lightbox-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'lightbox-backdrop') closeLightbox();
    });
    document.getElementById('btn-lightbox-zoom').addEventListener('click', toggleLightboxZoom);
    document.getElementById('lightbox-img').addEventListener('click', toggleLightboxZoom);

    // Command Palette wiring
    document.getElementById('cmdk-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'cmdk-backdrop') closeCmdk();
    });
    document.getElementById('cmdk-input').addEventListener('input', (e) => {
      renderCmdkResults(e.target.value);
    });
    document.getElementById('cmdk-input').addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (state.cmdkItems.length > 0) {
          state.cmdkActiveIndex = (state.cmdkActiveIndex + 1) % state.cmdkItems.length;
          updateCmdkSelection();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (state.cmdkItems.length > 0) {
          state.cmdkActiveIndex = (state.cmdkActiveIndex - 1 + state.cmdkItems.length) % state.cmdkItems.length;
          updateCmdkSelection();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const chosen = state.cmdkItems[state.cmdkActiveIndex];
        if (chosen && typeof chosen.action === 'function') {
          closeCmdk();
          chosen.action();
        }
      }
    });

    document.addEventListener('click', (e) => {
      if (state.notifDropdownOpen && !e.target.closest?.('.notif-wrap')) {
        state.notifDropdownOpen = false;
        const dd = document.getElementById('notif-dropdown');
        if (dd) dd.hidden = true;
      }
      const delivPop = document.getElementById('store-deliver-popover');
      if (delivPop && !delivPop.hidden && !e.target.closest?.('.store-deliver-wrap')) {
        delivPop.hidden = true;
      }
    });

    const getActiveDialogContainer = () => {
      const ids = [
        'lightbox-backdrop',
        'cmdk-backdrop',
        'checkout-modal-backdrop',
        'product-detail-backdrop',
        'cart-drawer-backdrop',
        'inspection-drawer-backdrop',
        'rma-modal-backdrop',
        'auth-modal-backdrop',
      ];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && !el.hidden) return el;
      }
      return null;
    };

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        const activeModal = getActiveDialogContainer();
        if (activeModal) {
          const focusables = Array.from(
            activeModal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
          ).filter((el) => el.offsetParent !== null);
          if (focusables.length > 0) {
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (e.shiftKey && (document.activeElement === first || !activeModal.contains(document.activeElement))) {
              e.preventDefault();
              last.focus();
            } else if (!e.shiftKey && (document.activeElement === last || !activeModal.contains(document.activeElement))) {
              e.preventDefault();
              first.focus();
            }
          }
        }
      }

      const isModK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';
      const activeTag = document.activeElement?.tagName;
      const typingInField = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';

      const zoomTarget = document.activeElement?.closest?.('[data-lightbox-src]');
      if (zoomTarget && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        openLightbox(
          zoomTarget.dataset.lightboxSrc,
          zoomTarget.dataset.lightboxTitle,
          zoomTarget.dataset.lightboxSub
        );
        return;
      }

      if (isModK || (e.key === '/' && !typingInField)) {
        e.preventDefault();
        if (document.getElementById('cmdk-backdrop').hidden) openCmdk();
        else closeCmdk();
        return;
      }

      if (e.key === 'Escape') {
        if (!document.getElementById('lightbox-backdrop').hidden) {
          closeLightbox();
          return;
        }
        if (!document.getElementById('cmdk-backdrop').hidden) {
          closeCmdk();
          return;
        }
        if (!document.getElementById('checkout-modal-backdrop')?.hidden) {
          closeCheckoutModal();
          return;
        }
        if (!document.getElementById('product-detail-backdrop')?.hidden) {
          closeProductDetail();
          return;
        }
        if (!document.getElementById('cart-drawer-backdrop')?.hidden) {
          closeCartDrawer();
          return;
        }
        if (state.notifDropdownOpen) {
          state.notifDropdownOpen = false;
          const dd = document.getElementById('notif-dropdown');
          if (dd) dd.hidden = true;
        }
        closeInspectionDrawer();
        closeRmaModal();
        closeAuthModal();
        closeMobileSidebar();
        return;
      }

      // Keyboard row triage inside Support Agent queue
      const anyOverlayOpen =
        !document.getElementById('lightbox-backdrop').hidden ||
        !document.getElementById('cmdk-backdrop').hidden ||
        !document.getElementById('checkout-modal-backdrop')?.hidden ||
        !document.getElementById('product-detail-backdrop')?.hidden ||
        !document.getElementById('cart-drawer-backdrop')?.hidden ||
        !document.getElementById('inspection-drawer-backdrop').hidden ||
        !document.getElementById('rma-modal-backdrop').hidden ||
        !document.getElementById('auth-modal-backdrop').hidden;

      if (
        !anyOverlayOpen &&
        !typingInField &&
        state.user &&
        (state.user.role === 'SUPPORT_AGENT' || state.user.role === 'ADMIN')
      ) {
        const rows = getFilteredSortedAdminRows();
        if (rows.length === 0) return;

        if (e.key === 'ArrowDown') {
          e.preventDefault();
          state.adminSelectedIndex =
            state.adminSelectedIndex < rows.length - 1 ? state.adminSelectedIndex + 1 : 0;
          renderAdminQueueTable();
          document.querySelector('#admin-queue-table-wrap tr.kb-selected')?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          state.adminSelectedIndex =
            state.adminSelectedIndex > 0 ? state.adminSelectedIndex - 1 : rows.length - 1;
          renderAdminQueueTable();
          document.querySelector('#admin-queue-table-wrap tr.kb-selected')?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter' && state.adminSelectedIndex >= 0 && rows[state.adminSelectedIndex]) {
          e.preventDefault();
          openInspectionDrawer(rows[state.adminSelectedIndex].id);
        }
      }
    });
  }

  // ============================================================================
  // Evidence Photo Lightbox & Command Palette
  // ============================================================================

  function openLightbox(src, title, sub) {
    const validSrc = safeImageUrl(src);
    if (!validSrc) return;
    state.lightboxZoomed = false;
    const imgEl = document.getElementById('lightbox-img');
    if (validSrc.startsWith('/api/uploads/')) {
      imgEl.src = createFallbackSvgDataUri('Loading...');
      imgEl.setAttribute('data-auth-src', validSrc);
      imgEl.removeAttribute('data-auth-loaded');
      hydrateAuthImages(document.getElementById('lightbox-backdrop'));
    } else {
      imgEl.removeAttribute('data-auth-src');
      imgEl.src = validSrc;
    }
    document.getElementById('lightbox-title').textContent = title || 'Evidence Inspection';
    document.getElementById('lightbox-sub').textContent = sub || '';
    document.getElementById('lightbox-stage').classList.remove('is-zoomed');
    document.getElementById('btn-lightbox-zoom').textContent = 'Zoom 2×';
    document.getElementById('lightbox-backdrop').hidden = false;
  }

  function toggleLightboxZoom() {
    state.lightboxZoomed = !state.lightboxZoomed;
    document.getElementById('lightbox-stage').classList.toggle('is-zoomed', state.lightboxZoomed);
    document.getElementById('btn-lightbox-zoom').textContent = state.lightboxZoomed ? 'Fit to screen' : 'Zoom 2×';
  }

  function closeLightbox() {
    document.getElementById('lightbox-backdrop').hidden = true;
    state.lightboxZoomed = false;
  }

  function buildCmdkCatalog() {
    const items = [];
    if (state.user) {
      if (state.user.role === 'SUPPORT_AGENT' || state.user.role === 'ADMIN') {
        state.adminQueue.forEach((r) => {
          items.push({
            group: 'RMAs in Queue',
            title: `${r.rmaCode} · ${r.customerName}`,
            sub: `${r.productName} · ${r.sku} · ${formatMoney(r.refundAmount)}`,
            meta: humanStatus(r.status),
            action: () => openInspectionDrawer(r.id),
          });
        });
        [
          { key: 'ALL', label: 'Filter: All RMAs' },
          { key: 'PENDING_REVIEW', label: 'Filter: Pending Review' },
          { key: 'AI_AUTO_APPROVED', label: 'Filter: AI Auto-Approved' },
          { key: 'HIGH_RISK', label: 'Filter: High-Risk Fraud' },
        ].forEach((f) => {
          items.push({
            group: 'Queue Views',
            title: f.label,
            sub: 'Update active Support Operations filter',
            meta: 'View',
            action: () => applyAdminFilter(f.key),
          });
        });
      } else if (state.user.role === 'CUSTOMER') {
        state.customerRmas.forEach((r) => {
          items.push({
            group: 'My Return Requests',
            title: `${r.rmaCode} · ${r.productName}`,
            sub: `${r.sku} · ${formatMoney(r.refundAmount)}`,
            meta: humanStatus(r.status),
            action: () => {
              state.customerTab = 'returns';
              updateShellChrome();
              renderCustomerPortal();
              const el = document.getElementById(`cust-rma-${r.rmaCode}`);
              if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            },
          });
        });
        [
          { tab: 'all', label: 'View: Orders & Returns Overview' },
          { tab: 'orders', label: 'View: Delivered Orders' },
          { tab: 'returns', label: 'View: Returns Tracker' },
        ].forEach((v) => {
          items.push({
            group: 'Customer Views',
            title: v.label,
            sub: 'Switch customer portal view',
            meta: 'View',
            action: () => {
              state.customerTab = v.tab;
              updateShellChrome();
              renderCustomerPortal();
            },
          });
        });
      } else if (state.user.role === 'WAREHOUSE_OPS') {
        state.warehouseInbound.forEach((r) => {
          items.push({
            group: 'Inbound Dock Packages',
            title: `${r.rmaCode} · ${r.sku}`,
            sub: `${r.productName} · ${humanStatus(r.status)}`,
            meta: 'Scan',
            action: () => {
              const inp = document.getElementById('warehouse-scan-input');
              if (inp) inp.value = r.rmaCode;
              lookupWarehouseCode(r.rmaCode);
            },
          });
        });
      }
    }

    return items;
  }

  function openCmdk() {
    const backdrop = document.getElementById('cmdk-backdrop');
    const input = document.getElementById('cmdk-input');
    backdrop.hidden = false;
    input.value = '';
    renderCmdkResults('');
    input.focus();
  }

  function closeCmdk() {
    document.getElementById('cmdk-backdrop').hidden = true;
  }

  function updateCmdkSelection() {
    const container = document.getElementById('cmdk-results');
    container.querySelectorAll('.cmdk-item').forEach((el, idx) => {
      const active = idx === state.cmdkActiveIndex;
      el.classList.toggle('active', active);
      if (active) el.scrollIntoView({ block: 'nearest' });
    });
  }

  function renderCmdkResults(queryStr) {
    const q = queryStr.trim().toLowerCase();
    const catalog = buildCmdkCatalog();
    const matched = catalog.filter(
      (item) =>
        !q ||
        item.title.toLowerCase().includes(q) ||
        item.sub.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q)
    );
    state.cmdkItems = matched.slice(0, 14);
    state.cmdkActiveIndex = 0;

    const container = document.getElementById('cmdk-results');
    if (state.cmdkItems.length === 0) {
      container.innerHTML = `<div class="cmdk-empty">No matching RMAs, views, or workspaces.</div>`;
      return;
    }

    let html = '';
    let lastGroup = '';
    state.cmdkItems.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        html += `<div class="cmdk-group-label">${esc(item.group)}</div>`;
        lastGroup = item.group;
      }
      html += `
        <button type="button" class="cmdk-item ${idx === 0 ? 'active' : ''}" data-cmdk-idx="${idx}" role="option">
          <div>
            <div class="cmdk-item-title">${esc(item.title)}</div>
            <div class="cmdk-item-sub">${esc(item.sub)}</div>
          </div>
          <span class="kbd-hint">${esc(item.meta)}</span>
        </button>
      `;
    });
    container.innerHTML = html;

    container.querySelectorAll('[data-cmdk-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = state.cmdkItems[Number(btn.dataset.cmdkIdx)];
        if (chosen && typeof chosen.action === 'function') {
          closeCmdk();
          chosen.action();
        }
      });
    });
  }

  async function init() {
    Api.configureHandlers({
      onToast: showToast,
      onAuthError: () => {
        state.user = null;
        loadUserScopedPreferences();
        routeActivePortal();
      },
    });

    bindStaticEvents();

    if (typeof window.MutationObserver !== 'undefined') {
      const obs = new window.MutationObserver(() => hydrateAuthImages(document));
      obs.observe(document.body, { childList: true, subtree: true });
    }

    const storedUser = Api.getStoredUser();
    const token = Api.getToken();

    if (storedUser && token) {
      state.user = storedUser;
    } else {
      state.user = null;
    }
    loadUserScopedPreferences();

    await ensureBootstrapLoaded();
    await routeActivePortal();
  }

  document.addEventListener('DOMContentLoaded', init);
})(window, document);
