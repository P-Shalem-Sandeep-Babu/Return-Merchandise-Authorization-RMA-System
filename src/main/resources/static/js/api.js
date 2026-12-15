/**
 * IntelliReturn Centralized Fetch API Client
 * - Injects JWT Authorization: Bearer <token> from localStorage
 * - Automatically handles HTTP 401, 403, and 409 Conflict (InvalidStateTransitionException)
 * - Supports JSON, multipart/form-data file uploads, and PDF blob downloads
 */
(function (window) {
  'use strict';

  const STORAGE_TOKEN_KEY = 'intellireturn_jwt';
  const STORAGE_USER_KEY = 'intellireturn_user';

  let onAuthErrorHandler = null;
  let onToastHandler = null;

  class ApiError extends Error {
    constructor(status, message, data) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.data = data || null;
    }
  }

  function getToken() {
    try {
      return window.localStorage.getItem(STORAGE_TOKEN_KEY);
    } catch {
      return null;
    }
  }

  function getStoredUser() {
    try {
      const raw = window.localStorage.getItem(STORAGE_USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function setSession(token, user) {
    try {
      if (token && user) {
        window.localStorage.setItem(STORAGE_TOKEN_KEY, token);
        window.localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(user));
      } else {
        window.localStorage.removeItem(STORAGE_TOKEN_KEY);
        window.localStorage.removeItem(STORAGE_USER_KEY);
      }
    } catch {
      // Ignore storage quota errors in restricted contexts
    }
  }

  function clearSession() {
    setSession(null, null);
  }

  function configureHandlers({ onAuthError, onToast }) {
    onAuthErrorHandler = onAuthError || null;
    onToastHandler = onToast || null;
  }

  async function request(endpoint, options = {}) {
    const { method = 'GET', body = null, isFormData = false, skipAuth = false } = options;
    const headers = {};

    if (!skipAuth) {
      const token = getToken();
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }

    if (body && !isFormData) {
      headers['Content-Type'] = 'application/json';
    }

    const fetchOptions = {
      method,
      headers,
      body: body ? (isFormData ? body : JSON.stringify(body)) : undefined,
    };

    let response;
    try {
      response = await window.fetch(endpoint, fetchOptions);
    } catch {
      const msg = 'Unable to reach IntelliReturn backend API. Check server connectivity.';
      if (onToastHandler) onToastHandler(msg, 'error');
      throw new ApiError(0, msg);
    }

    if (response.status === 204) {
      return null;
    }

    const contentType = response.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    const payload = isJson ? await response.json().catch(() => ({})) : await response.text().catch(() => '');

    if (!response.ok) {
      const serverMessage =
        (payload && typeof payload === 'object' && (payload.message || payload.error)) ||
        (typeof payload === 'string' && payload.trim()) ||
        `Request failed with status ${response.status}`;

      if (response.status === 401 && !skipAuth) {
        clearSession();
        if (onToastHandler) {
          onToastHandler(serverMessage || 'Session expired. Please sign in again.', 'error');
        }
        if (onAuthErrorHandler) onAuthErrorHandler();
      } else if (response.status === 403) {
        if (onToastHandler) {
          onToastHandler(`Access Denied (403): ${serverMessage}`, 'error');
        }
      } else if (response.status === 409) {
        // Explicit HTTP 409 Conflict (InvalidStateTransitionException) red alert toast
        if (onToastHandler) {
          onToastHandler(serverMessage, 'error');
        }
      } else {
        if (onToastHandler) {
          onToastHandler(serverMessage, 'error');
        }
      }

      throw new ApiError(response.status, serverMessage, payload);
    }

    return payload;
  }

  async function downloadPdfBlob(endpoint, fallbackFilename) {
    const token = getToken();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};

    const response = await window.fetch(endpoint, { method: 'GET', headers });
    if (!response.ok) {
      let msg = `Failed to download packing slip (${response.status})`;
      try {
        const err = await response.json();
        if (err && err.message) msg = err.message;
      } catch {
        // keep default
      }
      if (onToastHandler) onToastHandler(msg, 'error');
      throw new ApiError(response.status, msg);
    }

    const blob = await response.blob();
    const disposition = response.headers.get('content-disposition') || '';
    const filenameMatch = disposition.match(/filename="?([^"]+)"?/i);
    const filename = (filenameMatch && filenameMatch[1]) || fallbackFilename || 'rma-packing-slip.pdf';

    const blobUrl = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1500);
    return filename;
  }

  window.IntelliApi = {
    ApiError,
    getToken,
    getStoredUser,
    setSession,
    clearSession,
    configureHandlers,

    // Bootstrap & Auth
    getBootstrap: () => request('/api/bootstrap', { skipAuth: true }),
    switchWorkspace: (payload) =>
      request('/api/auth/workspace-switch', { method: 'POST', body: payload, skipAuth: true }),
    login: (email, password) =>
      request('/api/auth/login', { method: 'POST', body: { email, password }, skipAuth: true }),
    register: (fullName, email, password, role) =>
      request('/api/auth/register', { method: 'POST', body: { fullName, email, password, role }, skipAuth: true }),

    // Storefront & Portal A: Customer
    getShopProducts: () => request('/api/shop/products', { skipAuth: true }),
    getProductReviews: (productId) =>
      request(`/api/shop/products/${encodeURIComponent(productId)}/reviews`, { skipAuth: true }),
    postProductReview: (productId, payload) =>
      request(`/api/customer/products/${encodeURIComponent(productId)}/reviews`, { method: 'POST', body: payload }),
    validatePromoCode: (code, subtotal) =>
      request('/api/shop/promo/validate', { method: 'POST', body: { code, subtotal }, skipAuth: true }),
    placeCustomerOrder: (items, checkoutOpts = {}) =>
      request('/api/customer/orders', {
        method: 'POST',
        body: {
          items,
          applyStoreCredit: Boolean(checkoutOpts.applyStoreCredit),
          promoCode: checkoutOpts.promoCode || null,
          paymentMethod: checkoutOpts.paymentMethod || 'UPI / Instant Pay',
          emiPlan: checkoutOpts.emiPlan || null,
          deliveryAddress: checkoutOpts.deliveryAddress || null,
        },
      }),
    getCustomerWallet: () => request('/api/customer/wallet'),
    getCustomerOrders: () => request('/api/customer/orders'),
    advanceOrderDelivery: (orderId, deliverImmediately = false) =>
      request(`/api/customer/orders/${encodeURIComponent(orderId)}/advance-delivery`, {
        method: 'POST',
        body: { deliverImmediately },
      }),
    downloadOrderInvoice: (orderId, orderNumber) =>
      downloadPdfBlob(`/api/customer/orders/${encodeURIComponent(orderId)}/invoice`, `GST-Invoice-${orderNumber || orderId}.pdf`),
    getCustomerAddresses: () => request('/api/customer/addresses'),
    addCustomerAddress: (payload) =>
      request('/api/customer/addresses', { method: 'POST', body: payload }),
    setDefaultCustomerAddress: (addressId) =>
      request(`/api/customer/addresses/${encodeURIComponent(addressId)}/default`, { method: 'PUT' }),
    deleteCustomerAddress: (addressId) =>
      request(`/api/customer/addresses/${encodeURIComponent(addressId)}`, { method: 'DELETE' }),
    getCustomerRmas: () => request('/api/customer/rma'),
    simulateCustomerRma: (payload) =>
      request('/api/customer/rma/simulate', { method: 'POST', body: payload }),
    createCustomerRma: (formData) =>
      request('/api/customer/rma', { method: 'POST', body: formData, isFormData: true }),
    markRmaShipped: (rmaId, payload) =>
      request(`/api/customer/rma/${encodeURIComponent(rmaId)}/ship`, { method: 'POST', body: payload || {} }),
    simulateCarrierWebhook: (rmaId) =>
      request(`/api/customer/rma/${encodeURIComponent(rmaId)}/carrier-webhook`, { method: 'POST' }),
    downloadPackingSlip: (rmaId, rmaCode) =>
      downloadPdfBlob(`/api/customer/rma/${encodeURIComponent(rmaId)}/slip`, `${rmaCode || rmaId}-packing-slip.pdf`),

    // Portal B: Support Agent / Admin
    getAdminAnalytics: () => request('/api/admin/analytics'),
    getAdminWallets: () => request('/api/admin/wallets'),
    getAdminCatalog: () => request('/api/admin/products'),
    createAdminProduct: (payload) => request('/api/admin/products', { method: 'POST', body: payload }),
    adjustAdminProductStock: (id, deltaSellable, deltaRefurb = 0) =>
      request(`/api/admin/products/${encodeURIComponent(id)}/stock`, {
        method: 'PUT',
        body: { deltaSellable, deltaRefurb },
      }),

    // Notifications (All signed-in roles)
    getNotifications: () => request('/api/notifications'),
    markNotificationRead: (id) => request(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'PUT' }),
    markAllNotificationsRead: () => request('/api/notifications/read-all', { method: 'PUT' }),
    getAdminQueue: (filter) =>
      request(`/api/admin/rma/queue${filter && filter !== 'ALL' ? `?filter=${encodeURIComponent(filter)}` : ''}`),
    getAdminRmaDetail: (rmaId) => request(`/api/admin/rma/${encodeURIComponent(rmaId)}`),
    decideAdminRma: (rmaId, decisionPayload) =>
      request(`/api/admin/rma/${encodeURIComponent(rmaId)}/decide`, { method: 'POST', body: decisionPayload }),

    // Portal C: Warehouse Ops
    getWarehouseInboundList: () => request('/api/warehouse/rma'),
    lookupWarehouseRma: (code) => request(`/api/warehouse/rma/${encodeURIComponent(code)}`),
    receiveWarehousePackage: (rmaId) =>
      request(`/api/warehouse/rma/${encodeURIComponent(rmaId)}/receive`, { method: 'POST' }),
    askWarehouseAiCopilot: (rmaId, inspectorNotes, unboxingFile) => {
      if (unboxingFile) {
        const fd = new FormData();
        fd.append('inspectorNotes', inspectorNotes);
        fd.append('unboxingImage', unboxingFile);
        return request(`/api/warehouse/rma/${encodeURIComponent(rmaId)}/ai-assist`, {
          method: 'POST',
          body: fd,
          isFormData: true,
        });
      }
      return request(`/api/warehouse/rma/${encodeURIComponent(rmaId)}/ai-assist`, {
        method: 'POST',
        body: { inspectorNotes },
      });
    },
    completeWarehouseInspection: (rmaId, payload) =>
      request(`/api/warehouse/rma/${encodeURIComponent(rmaId)}/inspect`, { method: 'POST', body: payload }),
  };
})(window);
