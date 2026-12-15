import { hasPermission } from '../../security/roles.js';
import { getSummaryStats } from '../../services/insights.service.js';

export async function viewAdminOverview(req, res, next) {
  const can = permission => hasPermission('gym', req.user.role, permission);
  try {
    const summary = can('members.read') && can('checkins.write') ? await getSummaryStats(req.gymId) : null;
    const actions = [];
    if (can('checkins.write')) actions.push({ href: '/admin/admin-kiosk', label: 'Open check-in kiosk', description: 'Find and check in arriving members.' });
    if (can('members.read')) actions.push({ href: '/admin/all-members', label: 'View members', description: 'Find member records and manage accounts.' });
    if (can('billing.read')) actions.push({ href: '/admin/billing', label: 'Membership & billing', description: 'Review memberships, invoices and payments.' });
    if (req.user.role === 'gym_trainer') actions.push({ href: '/admin/training', label: 'Training workspace', description: 'See assigned members and upcoming sessions.' });
    actions.push({ href: '/admin/settings', label: 'Gym settings & security', description: 'Manage the settings available to your account.' });
    return res.render('admin/admin-overview', { activePage: 'overview', gym: req.gym, summary, actions });
  } catch (error) {
    return next(error);
  }
}
