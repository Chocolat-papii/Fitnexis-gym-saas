export const planFeatures = {
  smart_attendance: 'Smart attendance, QR and occupancy',
  access_integrations: 'Access devices and consolidated attendance',
  financial_reports: 'Financial reporting',
  staff: 'Staff management',
  branches: 'Branch management',
  online_payments: 'Online member payments',
  classes: 'Classes and bookings',
  paid_sessions: 'Individual paid sessions',
  multi_branch: 'Multi-branch management',
  advanced_analytics: 'Advanced analytics'
};

export const pricingTierDetails = {
  1: {
    description: 'Run your gym. Stay organised.',
    highlights: ['Member profiles and membership management', 'Cash recording and EFT proof review', 'Attendance, expiry and freeze tracking', 'Gym dashboard and basic financial reports', 'Basic staff management']
  },
  2: {
    description: 'Grow your gym. Unlock more revenue.',
    includes: 'Everything in Starter, plus',
    highlights: ['Online member payments and automated processing', 'Paid and free classes, scheduling and booking capacity', 'Individual paid sessions and class attendance', 'Member self-service portal and in-app payment reminders', 'Enhanced reporting and staff permissions']
  },
  3: {
    description: 'Scale your business across locations.',
    includes: 'Everything in Growth, plus',
    highlights: ['Multi-branch management and branch-level staff allocation', 'Business-wide reporting and advanced analytics', 'Advanced payment reconciliation', 'Priority support and assisted onboarding']
  },
  4: {
    description: 'For franchises, large gym groups and fitness organisations.',
    highlights: ['Negotiated member, staff and branch capacity', 'Organisation-wide reporting and custom permissions', 'API access and integrations by agreement', 'Migration assistance, custom onboarding and dedicated account management']
  }
};

export const commercialAddOns = [
  {name: 'Additional 100 active members', priceCents: 9900, eligibility: 'By arrangement'},
  {name: 'Additional 5 staff accounts', priceCents: 9900, eligibility: 'By arrangement'},
  {name: 'Additional branch', priceCents: 19900, eligibility: 'Advanced'},
  {name: 'Custom-branded member portal', priceCents: 14900, eligibility: 'By arrangement'},
  {name: 'Advanced analytics', priceCents: 9900, eligibility: 'Growth'},
  {name: 'Assisted onboarding', priceCents: null, eligibility: 'By arrangement'}
];

export function planCommissionLabel(plan, fallbackBps) {
  if (plan.price_cents === null) return 'Negotiated';
  if (!plan.features.includes('online_payments')) return 'Unavailable';
  const rate = `${Number(plan.commission_bps ?? fallbackBps) / 100}%`;
  return plan.commission_bps == null ? `${rate} (default)` : rate;
}

// The same plan applies to entitlements and new payment quotes at a scheduled downgrade boundary.
export const entitlementPlanId = `CASE
  WHEN s.status IN ('active', 'overdue') AND s.period_end <= NOW()
    AND NOT s.cancel_at_period_end AND scheduled.pricing_tier < current_plan.pricing_tier
  THEN scheduled.id
  ELSE current_plan.id
END`;
