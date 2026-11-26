import { normalizeMediaUrls } from './media-urls';
/* ═══════════════════════════════════════════
   SPROUTY api.js — Backend API Client
   All calls go through /api/v1/... (proxied by nginx)
   ═══════════════════════════════════════════ */

// nginx proxies /api/v1/* to the backend container.
export const API_BASE = '/api/v1';

let _csrfToken = null;

function _showApiDownBanner() {
  if (document.getElementById('api-down-banner')) return;
  const div = document.createElement('div');
  div.id = 'api-down-banner';
  div.setAttribute('role', 'alert');
  div.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#FEF3C7;color:#92400E;border-bottom:1.5px solid #FDE68A;padding:10px 16px;font-family:system-ui,sans-serif;font-size:.9rem;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.06)';
  div.textContent = 'Hệ thống đang bảo trì — một số tính năng tạm thời không khả dụng. Vui lòng thử lại sau ít phút.';
  document.body && document.body.appendChild(div);
}

function _hideApiDownBanner() {
  const el = document.getElementById('api-down-banner');
  if (el) el.remove();
}

/** An error thrown by _fetch: carries the HTTP status and the parsed body. */
export interface ApiError extends Error {
  status: number;
  data?: unknown;
  networkError?: boolean;
}

async function _fetch(path: string, options: RequestInit = {}): Promise<any> {
  const method = (options.method || 'GET').toUpperCase();
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  // Only send Content-Type: application/json when there's actually a JSON
  // body — Fastify rejects bodiless requests (GET, and DELETE calls like
  // "remove"/"revoke" that pass no body) that still carry this header with
  // "Body cannot be empty when content-type is set to 'application/json'".
  const headers = (options.body && !isFormData) ? { 'Content-Type': 'application/json' } : {};

  // Include CSRF token for mutating requests
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && _csrfToken) {
    headers['X-CSRF-Token'] = _csrfToken;
  }

  let res;
  try {
    res = await fetch(API_BASE + path, {
      credentials: 'include',
      headers: { ...headers, ...(options.headers || {}) },
      ...options,
    });
  } catch (networkErr) {
    // Network failure — show maintenance banner once.
    _showApiDownBanner();
    const err = new Error('Không thể kết nối đến máy chủ. Vui lòng thử lại sau.') as ApiError;
    err.status = 0;
    err.networkError = true;
    throw err;
  }

  // Parse first: whether the API is reachable is answered by what came back,
  // not by the status code alone.
  let data;
  try { data = await res.json(); } catch { data = null; }

  // The banner means "we cannot reach the server", so it has to be driven by
  // that and nothing else. A 502 carrying a JSON message came *from* the API,
  // which is therefore up — it is one feature failing, usually an upstream the
  // API itself depends on. The AI assistant running out of provider credit was
  // enough to put a site-wide "đang bảo trì" banner over a perfectly healthy
  // shop, which is both wrong and alarming.
  const apiAnswered = data !== null && typeof data === 'object';
  if (res.status >= 502 && res.status <= 504 && !apiAnswered) {
    _showApiDownBanner();
  } else if (res.ok || apiAnswered) {
    _hideApiDownBanner();
  }

  if (data === null) data = {};

  if (!res.ok) {
    const err = new Error(data.message || `HTTP ${res.status}`) as ApiError;
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return normalizeMediaUrls(data);
}

/**
 * A multipart POST that reports how much has been sent. fetch cannot, and a
 * video of a few hundred megabytes uploading behind a static "Đang tải lên…"
 * looks exactly like one that has hung.
 */
export function uploadWithProgress(
  path: string,
  form: FormData,
  onProgress: (loaded: number, total: number) => void,
): Promise<any> {
  const send = (retried: boolean): Promise<any> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API_BASE + path);
      xhr.withCredentials = true;
      if (_csrfToken) xhr.setRequestHeader('X-CSRF-Token', _csrfToken);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded, e.total);
      };
      xhr.onload = () => {
        let data: any = null;
        try { data = JSON.parse(xhr.responseText); } catch { data = null; }
        if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
        // A stale CSRF token after a reload: fetch a fresh one and send once more.
        if (xhr.status === 403 && !retried) {
          return API.auth.getCsrf().catch(() => null).then(() => send(true)).then(resolve, reject);
        }
        const err = new Error(data?.message || `Tải lên thất bại (HTTP ${xhr.status}).`) as ApiError;
        err.status = xhr.status;
        err.data = data;
        reject(err);
      };
      xhr.onerror = () => {
        const err = new Error('Mất kết nối khi đang tải lên. Vui lòng thử lại.') as ApiError;
        err.status = 0;
        err.networkError = true;
        reject(err);
      };
      xhr.send(form);
    });
  return (_csrfToken ? Promise.resolve() : API.auth.getCsrf().catch(() => null)).then(() => send(false));
}

export const API = {
  garden: {
    benefits() { return _fetch('/me/benefits'); },
    save(value: { scene: string; decoration: string }) { return _fetch('/me/garden', { method: 'PUT', body: JSON.stringify(value) }); },
  },
  auth: {
    me() { return _fetch('/auth/me'); },

    /** Your own display name. */
    updateProfile(name: string) {
      return _fetch('/auth/profile', { method: 'PATCH', body: JSON.stringify({ name }) });
    },

    changePassword(currentPassword, newPassword) {
      return _fetch('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
    },

    async login(email, password) {
      const data = await _fetch('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      if (data.csrfToken) _csrfToken = data.csrfToken;
      return data;
    },

    async register(name, email, password) {
      const data = await _fetch('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, email, password }),
      });
      if (data.csrfToken) _csrfToken = data.csrfToken;
      return data;
    },

    async logout() {
      // _csrfToken lives in memory and is wiped on every full page navigation
      // (admin/employee pages are separate HTML documents, not an SPA). If the
      // page's own background CSRF-seed fetch hasn't resolved yet, this call
      // would otherwise go out with no token and get rejected. Make sure we
      // have a token first so a real, still-active session actually gets logged out.
      if (!_csrfToken) {
        try { await this.getCsrf(); } catch { /* not logged in / no session to refresh */ }
      }
      // Only drop the in-memory CSRF token when the session is *actually*
      // gone — i.e. on success or when the server says the session is already
      // invalid (401). On 5xx or network failure the session is likely
      // still alive on the server, so keeping the token enables a clean retry.
      try {
        const result = await _fetch('/auth/logout', { method: 'POST' });
        _csrfToken = null;
        return result;
      } catch (err) {
        if (err.status === 403) {
          // CSRF mismatch even after refreshing the token — retry once with a
          // freshly-fetched token before giving up, in case of a race with the
          // page's background seed fetch.
          try {
            await this.getCsrf();
            const result = await _fetch('/auth/logout', { method: 'POST' });
            _csrfToken = null;
            return result;
          } catch (retryErr) {
            if (retryErr.status === 401) _csrfToken = null;
            throw retryErr;
          }
        }
        if (err.status === 401) _csrfToken = null;
        throw err;
      }
    },

    async getCsrf() {
      const data = await _fetch('/auth/csrf');
      if (data.csrfToken) _csrfToken = data.csrfToken;
      return data;
    },
  },

  products: {
    list(params = {})  { return _fetch('/products?' + new URLSearchParams(params)); },
    get(id)            { return _fetch(`/products/${id}`); },
    /** Species available to filter by, with kit counts. Public. */
    species()          { return _fetch('/products/species'); },
  },

  workshops: {
    list()       { return _fetch('/workshops'); },
    get(id)      { return _fetch(`/workshops/${id}`); },
    register(d)  { return _fetch('/workshops/register', { method: 'POST', body: JSON.stringify(d) }); },
    /** What the signed-in customer has booked. */
    mine()       { return _fetch('/me/workshops'); },
    payment(id)  { return _fetch(`/me/workshops/${id}/payment`); },
    cancelMine(id) {
      return _fetch(`/me/workshops/${id}/cancel`, { method: 'PATCH' });
    },
  },

  // Reviews of what a customer bought and received.
  reviews: {
    forProduct(productId, params = {}) { return _fetch(`/products/${productId}/reviews?` + new URLSearchParams(params)); },
    mine()               { return _fetch('/me/reviews'); },
    create(data)         { return _fetch('/me/reviews', { method: 'POST', body: JSON.stringify(data) }); },
    update(id, data)     { return _fetch(`/me/reviews/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); },
    remove(id)           { return _fetch(`/me/reviews/${id}`, { method: 'DELETE' }); },
    uploadImage(form)    { return _fetch('/me/review-images', { method: 'POST', body: form }); },
  },

  // Reviews of workshop sessions, by parents whose child was checked in.
  // Photos go through reviews.uploadImage, like a product review's.
  workshopReviews: {
    list(params = {})    { return _fetch('/workshop-reviews?' + new URLSearchParams(params)); },
    mine()               { return _fetch('/me/workshop-reviews'); },
    create(data)         { return _fetch('/me/workshop-reviews', { method: 'POST', body: JSON.stringify(data) }); },
    update(id, data)     { return _fetch(`/me/workshop-reviews/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); },
    remove(id)           { return _fetch(`/me/workshop-reviews/${id}`, { method: 'DELETE' }); },
  },

  orders: {
    create(data) { return _fetch('/orders', { method: 'POST', body: JSON.stringify(data) }); },
    list(params = {}) { return _fetch('/orders?' + new URLSearchParams(params)); },
    get(id)      { return _fetch(`/orders/${id}`); },
    cancel(id)   { return _fetch(`/orders/${id}/cancel`, { method: 'PATCH' }); },
    /** "Đã nhận được hàng" — the customer confirms the parcel arrived. */
    received(id) { return _fetch(`/orders/${id}/received`, { method: 'POST' }); },
    /**
     * Credits an order with no bank transaction behind it, for local testing
     * and demos. The server refuses this outright unless it was started with
     * ALLOW_FAKE_PAYMENTS=true and a non-production NODE_ENV — and the payment
     * page only offers the button when the server said it would accept one.
     */
    simulatePayment(id) {
      return _fetch(`/orders/${id}/simulate-payment`, { method: 'POST' });
    },
    updateShipping(id, data) {
      return _fetch(`/orders/${id}/shipping`, { method: 'PATCH', body: JSON.stringify(data) });
    },
  },

  // The door: employees own this, so it sits beside the customer calls
  // rather than under admin.
  attendance: {
    /** The sessions an admin put me on: from today on, or the 90 days before. */
    mine(when = 'upcoming')       { return _fetch('/admin/attendance/mine?' + new URLSearchParams({ when })); },
    /** One of my sessions, with its register. */
    session(workshopId)           { return _fetch(`/admin/attendance/${workshopId}`); },
    lookup(code)                  { return _fetch('/admin/attendance/lookup?' + new URLSearchParams({ code })); },
    checkIn(workshopId, regId, attendedCount = undefined) {
      return _fetch(`/admin/attendance/${workshopId}/${regId}`, {
        method: 'POST',
        body: JSON.stringify({ attendedCount }),
      });
    },
    undo(workshopId, regId) {
      return _fetch(`/admin/attendance/${workshopId}/${regId}`, { method: 'DELETE' });
    },
    /** Paid at the door, in cash: on the session's day, the ticket's amount, once. */
    cash(workshopId, regId) {
      return _fetch(`/admin/attendance/${workshopId}/${regId}/cash`, { method: 'POST' });
    },
  },

  admin: {
    /** Every review, with who wrote it; answer and moderate. */
    reviews: {
      list(params = {})         { return _fetch('/admin/reviews?' + new URLSearchParams(params)); },
      /** Delivered shop orders that came back with a review, overall and per product. */
      coverage(params = {})     { return _fetch('/admin/reviews/coverage?' + new URLSearchParams(params)); },
      reply(id, reply)          { return _fetch(`/admin/reviews/${id}/reply`, { method: 'PATCH', body: JSON.stringify({ reply }) }); },
      setStatus(id, status, reason = undefined) {
        return _fetch(`/admin/reviews/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, reason }) });
      },
    },
    /** The same, for workshop sessions. */
    workshopReviews: {
      list(params = {})         { return _fetch('/admin/workshop-reviews?' + new URLSearchParams(params)); },
      reply(id, reply)          { return _fetch(`/admin/workshop-reviews/${id}/reply`, { method: 'PATCH', body: JSON.stringify({ reply }) }); },
      setStatus(id, status, reason = undefined) {
        return _fetch(`/admin/workshop-reviews/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, reason }) });
      },
    },
    users: {
      list(params = {}) { return _fetch('/admin/users?' + new URLSearchParams(params)); },
      create(d)       { return _fetch('/admin/users', { method: 'POST', body: JSON.stringify(d) }); },
      update(id, d)   { return _fetch(`/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(d) }); },
      resetPassword(id, password) {
        return _fetch(`/admin/users/${id}/reset-password`, { method: 'POST', body: JSON.stringify({ password }) });
      },
      /** Complimentary VIP for `days` days, after any VIP the customer already has. */
      grantVip(id, days = 30) { return _fetch(`/admin/users/${id}/grant-vip`, { method: 'POST', body: JSON.stringify({ days }) }); },
      revokeVip(id)   { return _fetch(`/admin/users/${id}/grant-vip`, { method: 'DELETE' }); },
    },
    products: {
      list(params = {})   { return _fetch('/admin/products?' + new URLSearchParams(params)); },
      /** The plant species an admin can put a kit on sale as. */
      species()           { return _fetch('/admin/products/species'); },
      /** Uploads one photo and returns its URL, before the product exists. */
      uploadImage(form)   { return _fetch('/admin/products/images', { method: 'POST', body: form }); },
      sales()             { return _fetch('/admin/products/sales'); },
      create(d)           { return _fetch('/admin/products', { method: 'POST', body: JSON.stringify(d) }); },
      update(id, d)       { return _fetch(`/admin/products/${id}`, { method: 'PUT', body: JSON.stringify(d) }); },
      remove(id)          { return _fetch(`/admin/products/${id}`, { method: 'DELETE' }); },
    },
    videos: {
      list(productId)        { return _fetch(`/admin/products/${productId}/videos`); },
      create(productId, body){ return _fetch(`/admin/products/${productId}/videos`, { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body) }); },
      /** The same upload, reporting bytes sent so the panel can show a bar. */
      upload(productId, form: FormData, onProgress: (loaded: number, total: number) => void) {
        return uploadWithProgress(`/admin/products/${productId}/videos`, form, onProgress);
      },
      update(id, d)          { return _fetch(`/admin/videos/${id}`, { method: 'PUT', body: JSON.stringify(d) }); },
      remove(id)             { return _fetch(`/admin/videos/${id}`, { method: 'DELETE' }); },
      thumbnail(id, form)    { return _fetch(`/admin/videos/${id}/upload-thumbnail`, { method: 'POST', body: form }); },
    },
    orders: {
      list(params = {})        { return _fetch('/admin/orders?' + new URLSearchParams(params)); },
      counts(params = {})      { return _fetch('/admin/orders/counts?' + new URLSearchParams(params)); },
      markPaid(id)             { return _fetch(`/admin/orders/${id}/mark-paid`, { method: 'POST' }); },
      updateStatus(id, status, parcel = {}) { return _fetch(`/admin/orders/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, ...parcel }) }); },
    },
    redeemCodes: {
      list(params = {})  { return _fetch('/admin/redeem-codes?' + new URLSearchParams(params)); },
      create(d)          { return _fetch('/admin/redeem-codes', { method: 'POST', body: JSON.stringify(d) }); },
      update(id, d)      { return _fetch(`/admin/redeem-codes/${id}`, { method: 'PATCH', body: JSON.stringify(d) }); },
      remove(id)         { return _fetch(`/admin/redeem-codes/${id}`, { method: 'DELETE' }); },
      redemptions(id)    { return _fetch(`/admin/redeem-codes/${id}/redemptions`); },
      revokeRedemption(id, redemptionId) { return _fetch(`/admin/redeem-codes/${id}/redemptions/${redemptionId}`, { method: 'DELETE' }); },
    },
    blog: {
      list(params = {})  { return _fetch('/admin/blog?' + new URLSearchParams(params)); },
      create(d)          { return _fetch('/admin/blog', { method: 'POST', body: JSON.stringify(d) }); },
      update(id, d)      { return _fetch(`/admin/blog/${id}`, { method: 'PUT', body: JSON.stringify(d) }); },
      status(id, status) { return _fetch(`/admin/blog/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }); },
      remove(id)         { return _fetch(`/admin/blog/${id}`, { method: 'DELETE' }); },
      cover(id, form)    { return _fetch(`/admin/blog/${id}/cover`, { method: 'POST', body: form }); },
      image(form)        { return _fetch('/admin/blog-images', { method: 'POST', body: form }); },
    },
    audit: {
      list(params = {}) { return _fetch('/admin/audit-logs?' + new URLSearchParams(params)); },
      actions()         { return _fetch('/admin/audit-logs/actions'); },
    },
    userImages: {
      list(params = {})  { return _fetch('/admin/user-images?' + new URLSearchParams(params)); },
      counts()           { return _fetch('/admin/user-images/counts'); },
      status(id, status, details = {}) { return _fetch(`/admin/user-images/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, ...details }) }); },
    },
    workshops: {
      list(params = {})  { return _fetch('/admin/workshops?' + new URLSearchParams(params)); },
      stats()            { return _fetch('/admin/workshops/stats'); },
      create(data)       { return _fetch('/admin/workshops', { method: 'POST', body: JSON.stringify(data) }); },
      update(id, data)   { return _fetch(`/admin/workshops/${id}`, { method: 'PUT', body: JSON.stringify(data) }); },
      remove(id)         { return _fetch(`/admin/workshops/${id}`, { method: 'DELETE' }); },
      registrations(id)  { return _fetch(`/admin/workshops/${id}/registrations`); },
      uploadCover(form)  { return _fetch('/admin/workshop-images', { method: 'POST', body: form }); },
      /** Active employees, each with the sessions they already run. */
      staffOptions()     { return _fetch('/admin/workshops/staff-options'); },
      markRegistrationPaid(id, registrationId) {
        return _fetch(`/admin/workshops/${id}/registrations/${registrationId}/mark-paid`, { method: 'POST' });
      },
      setRegistrationStatus(id, registrationId, status) {
        return _fetch(`/admin/workshops/${id}/registrations/${registrationId}`, {
          method: 'PATCH', body: JSON.stringify({ status }),
        });
      },
      cancelRegistration(id, registrationId) {
        return _fetch(`/admin/workshops/${id}/registrations/${registrationId}`, { method: 'DELETE' });
      },
    },
    stats(params = {}) { return _fetch('/admin/stats?' + new URLSearchParams(params)); },
  },

  chat: {
    // The server owns the system prompt now (finding F-07) — it knows who is
    // signed in and looks the catalogue up itself, so sending one from here
    // would only be a claim it has to ignore.
    send(messages, imageDataUrl?) {
      return _fetch('/chat', { method: 'POST', body: JSON.stringify({ messages, imageDataUrl }) });
    },
  },

  videos: {
    listForProduct(productId) { return _fetch(`/products/${productId}/videos`); },
    /** Public: titles and lengths only, for the shop before anyone has bought. */
    summary(productId)        { return _fetch(`/products/${productId}/videos/summary`); },
    get(videoId)              { return _fetch(`/videos/${videoId}`); },
    progress(videoId, data)   { return _fetch(`/videos/${videoId}/progress`, { method: 'POST', body: JSON.stringify(data) }); },
  },

  myImages: {
    // `plantId` names whose album: one account may grow the same kit twice.
    list(productId, plantId = '')         { return _fetch(`/my-products/${productId}/images${plantId ? `?plant=${encodeURIComponent(plantId)}` : ''}`); },
    upload(productId, form, plantId = '') { return _fetch(`/my-products/${productId}/images${plantId ? `?plant=${encodeURIComponent(plantId)}` : ''}`, { method: 'POST', body: form }); },
    update(id, data)       { return _fetch(`/my-images/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); },
    remove(id)             { return _fetch(`/my-images/${id}`, { method: 'DELETE' }); },
  },

  // VIP Garden, bought on /vip and nowhere else. Paying the order this
  // creates is the upgrade; there is no code to enter afterwards.
  membership: {
    plans()           { return _fetch('/membership/plans'); },
    /** Tier, expiry, and an unpaid VIP order if one is waiting. */
    mine()            { return _fetch('/me/membership'); },
    checkout(productId) {
      return _fetch('/membership/checkout', { method: 'POST', body: JSON.stringify({ productId }) });
    },
  },

  redeem: {
    apply(code, nickname?) {
      return _fetch('/redeem', { method: 'POST', body: JSON.stringify({ code, nickname }) });
    },
    entitlements()    { return _fetch('/me/entitlements'); },
  },

  /** The simulated plant a kit unlocks. See backend/src/services/plant-sim.js. */
  plants: {
    /** Turns an activation code into a plant. */
    activate(code: string, nickname?: string) {
      return _fetch('/me/plants/activate', {
        method: 'POST',
        body: JSON.stringify({ code, nickname }),
      });
    },
    list()        { return _fetch('/me/plants'); },
    /** Note: this advances the simulation to now, so it is not a pure read. */
    get(id: string) { return _fetch(`/me/plants/${id}`); },
    care(id: string, action: string) {
      return _fetch(`/me/plants/${id}/care`, { method: 'POST', body: JSON.stringify({ action }) });
    },
    /** Sows a dead plant again from seed, on the same kit. */
    replant(id: string) {
      return _fetch(`/me/plants/${id}/replant`, { method: 'POST' });
    },
    /** Sows a finished plant's saved seeds as a new season: a new plant of the same kit. */
    sowSeeds(id: string) {
      return _fetch(`/me/plants/${id}/sow-seeds`, { method: 'POST' });
    },
    /** The species harvested so far, out of those the shop sells. */
    collection() { return _fetch('/me/plants/collection'); },
    setDevice(id: string, type: string, autoMode: boolean) {
      return _fetch(`/me/plants/${id}/devices`, {
        method: 'PATCH',
        body: JSON.stringify({ type, autoMode }),
      });
    },
    rename(id: string, nickname: string) {
      return _fetch(`/me/plants/${id}`, { method: 'PATCH', body: JSON.stringify({ nickname }) });
    },
    /** Step-by-step help for one plant, grounded in its real numbers. */
    coach(id: string, question?: string) {
      return _fetch(`/me/plants/${id}/coach`, {
        method: 'POST',
        body: JSON.stringify({ question }),
      });
    },
    /** Starts the Plant Buddy thread over. */
    clearCoach(id: string) {
      return _fetch(`/me/plants/${id}/coach`, { method: 'DELETE' });
    },
    guide()       { return _fetch('/plants/guide'); },
  },

  rewards: {
    /** "Mua 3 tặng 1 workshop" progress; syncing happens server-side on read. */
    mine()        { return _fetch('/me/rewards'); },
  },

  blog: {
    list(params = {}) { return _fetch('/blog?' + new URLSearchParams(params)); },
    get(slug)         { return _fetch(`/blog/${encodeURIComponent(slug)}`); },
  },
};

// Seed CSRF token from existing session on page load
(async () => {
  try {
    const data = await _fetch('/auth/me');
    if (data.user) {
      const csrf = await _fetch('/auth/csrf');
      if (csrf.csrfToken) _csrfToken = csrf.csrfToken;
    }
  } catch { /* not logged in */ }
})();
