import { getUpcomingSessions } from '../../services/classSessions.service.js';
import { getMemberStats } from '../../services/attendance.service.js';
import { memberBillingSummary } from '../../services/billing.service.js';
import { dateOnly } from '../../services/billingDates.js';

const dateFormat = new Intl.DateTimeFormat('en-ZA', {
  dateStyle: 'medium', timeZone: 'Africa/Johannesburg'
});
const moneyFormat = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });

export async function viewMemberPortal(req, res, next) {
  const { gymId } = req;
  const userId = req.user.sub;
  const { member } = res.locals;
  try {
    const [sessions, bookings, attendance, billing] = await Promise.all([
      getUpcomingSessions(gymId),
      getUpcomingSessions(gymId, { bookedBy: userId }),
      getMemberStats(userId, gymId),
      memberBillingSummary(gymId, userId)
    ]);
    const { membership, summary } = billing;
    const bookedSessions = new Set(bookings.map(booking => booking.id));
    const missingDetails = [];
    if (!member.ecname?.trim() || !member.emergency_phone?.trim()) {
      missingDetails.push({ label: 'Add an emergency contact', href: '/member/personal-details' });
    }
    if (!member.street_address?.trim() || !member.city?.trim()) {
      missingDetails.push({ label: 'Add your address', href: '/member/personal-details' });
    }
    if (!member.profile_picture?.trim() || member.profile_picture === '/images/profile-pic.jpg') {
      missingDetails.push({ label: 'Add a profile photo', href: '/member/edit-profile' });
    }
    return res.render('dashboard/member-portal', {
      activePage: 'portal',
      gym: req.gym,
      sessions: sessions.filter(session => !bookedSessions.has(session.id)),
      bookings,
      attendance,
      membership,
      missingDetails,
      lastVisit: attendance.last_visit ? dateFormat.format(new Date(attendance.last_visit)) : 'No visits yet',
      nextBillingDate: membership?.status === 'active' && membership.next_bill_on
        ? dateFormat.format(new Date(dateOnly(membership.next_bill_on))) : 'Not scheduled',
      outstanding: moneyFormat.format(Number(summary.outstanding)),
      paymentDue: summary.next_due ? dateFormat.format(new Date(summary.next_due)) : null
    });
  } catch (error) {
    return next(error);
  }
}
