import { planFeatures } from '../config/commercialPricing.js';
import { gymHomeForRole, hasPermission } from '../security/roles.js';

export const manageSubscriptionUrl = '/admin/settings#subscription';
const noticePath = '/security/subscription-required';
const planLimits = { members: 'active members', staff: 'staff accounts', branches: 'branches' };

export function subscriptionNoticeUrl(reason, feature) {
  const params = new URLSearchParams({ reason, feature });
  return `${noticePath}?${params}`;
}

export function renderSubscriptionNotice(req, res) {
  const { reason, feature } = req.query;
  const label = typeof feature === 'string' && Object.hasOwn(planFeatures, feature) ? planFeatures[feature] : 'This feature';
  const limit = typeof feature === 'string' && Object.hasOwn(planLimits, feature) ? planLimits[feature] : null;
  let title = 'An active subscription is required';
  let description = `${label} requires an active Fitnexis subscription.`;
  if (reason === 'plan') {
    title = 'This feature needs a different plan';
    description = `${label} is unavailable on your gym’s current Fitnexis plan.`;
  } else if (reason === 'limit' && limit) {
    title = 'You’ve reached your plan limit';
    description = `Your Fitnexis plan has reached its limit for ${limit}.`;
  }
  const role = req.user.role;
  const canManage = hasPermission('gym', role, 'subscription.manage');
  const isMember = role === 'member';
  return res.status(402).render('security/request-error', {
    title, description, context: req.gym?.name,
    returnUrl: gymHomeForRole(role),
    returnLabel: isMember ? 'Back to member portal' : 'Back to admin overview',
    actionUrl: canManage ? manageSubscriptionUrl : null,
    actionLabel: 'Manage subscription',
    guidance: canManage ? null : isMember ? 'Contact your gym team for help with this feature.'
      : 'Ask your gym owner to review the Fitnexis subscription.'
  });
}
