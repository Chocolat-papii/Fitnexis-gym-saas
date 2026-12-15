import { STATUS_CODES } from 'node:http';
import { gymHomeForRole } from '../security/roles.js';

export function wantsBrowserPage(req) {
  return req.get('Sec-Fetch-Mode') === 'navigate' ||
    (!req.is('application/json') && req.accepts(['json', 'html']) === 'html');
}

const notices = {
  400: ['We couldn’t complete that request', 'Check the information you entered and try again.'],
  401: ['Sign in again', 'Please sign in again to continue.'],
  403: ['Access restricted', 'You don’t have permission to access this page or perform this action.'],
  404: ['Page not found', 'This page is unavailable. Check the address or return to your dashboard.'],
  409: ['This request could not be completed', 'Refresh the page and try again.'],
  413: ['The request is too large', 'Reduce the size of your upload and try again.'],
  423: ['Workspace unavailable', 'Contact your gym or Fitnexis for help accessing this workspace.'],
  426: ['Use a secure connection', 'Open Fitnexis over HTTPS to continue.'],
  429: ['Too many attempts', 'Wait a moment before trying again.'],
  503: ['Temporarily unavailable', 'Fitnexis couldn’t complete your request right now. Please try again shortly.']
};

function browserErrorDetails(req, status, body) {
  const [title, fallback] = notices[status] ||
    (status >= 500 ? ['Something went wrong', 'Please try again shortly.'] :
      [STATUS_CODES[status] || 'Request unsuccessful', 'Return to Fitnexis and try again.']);
  const candidate = typeof body === 'string' ? body.trim() : [body?.message, body?.error]
    .find(value => typeof value === 'string' && /\s/.test(value))?.trim();
  const description = status < 500 && candidate && candidate.length <= 500 &&
    candidate !== STATUS_CODES[status] && candidate !== `${status} ${STATUS_CODES[status]}`
    ? candidate : fallback;
  const platform = /^\/(?:platform(?:\/|$)|security\/mfa\/platform(?:\/|$))/.test(req.originalUrl.split('?')[0]);
  const role = req.user?.role;
  const returnUrl = platform ? '/platform' : role ? gymHomeForRole(role) : req.gym ? '/home' : '/';
  return {
    title, description,
    context: req.gym?.name,
    returnUrl,
    returnLabel: platform ? 'Back to platform' : role === 'member' ? 'Back to member portal'
      : role ? 'Back to admin overview' : 'Back to home',
    actionUrl: status === 401 ? (platform ? '/platform/login' : '/login') : null,
    actionLabel: 'Sign in again',
    guidance: null
  };
}

export function browserErrorPage(req, res, next) {
  if (!wantsBrowserPage(req)) return next();
  const send = res.send.bind(res);
  const json = res.json.bind(res);
  let renderingNotice = false;
  const canRender = () => !renderingNotice && !res.headersSent && res.statusCode >= 400;
  function show(body) {
    renderingNotice = true;
    res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
    res.removeHeader('Content-Type');
    res.removeHeader('Content-Length');
    res.removeHeader('Content-Disposition');
    return res.render('security/request-error', browserErrorDetails(req, res.statusCode, body));
  }
  res.json = body => canRender() ? show(body) : json(body);
  res.send = body => {
    const isHtml = typeof body === 'string' && /^\s*<(?:!doctype\s+html|html\b)/i.test(body);
    if (canRender() && typeof body === 'string' && !isHtml) return show(body);
    return send(body);
  };
  return next();
}

export function handleBrowserError(error, req, res, next) {
  if (res.headersSent || !wantsBrowserPage(req)) return next(error);
  const requestedStatus = error.status || error.statusCode;
  const status = Number.isInteger(requestedStatus) && requestedStatus >= 400 && requestedStatus <= 599
    ? requestedStatus : 500;
  if (status >= 500) console.error('Fitnexis page request failed:', error.code || error.name);
  res.status(status).json({ message: error.expose === true ? error.message : undefined });
}
