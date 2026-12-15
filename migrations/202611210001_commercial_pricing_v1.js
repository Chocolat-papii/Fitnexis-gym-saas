export async function up(k) {
  await k.schema.alterTable('saas_plans', t => {
    t.bigInteger('price_cents').nullable().alter();
    t.smallint('pricing_tier').unique();
    t.integer('commission_bps');
    t.check('commission_bps BETWEEN 0 AND 10000', [], 'saas_plan_commission_range');
    t.check('pricing_tier BETWEEN 1 AND 4', [], 'saas_pricing_tier_range');
    t.check('price_cents IS NOT NULL OR pricing_tier IS NOT DISTINCT FROM 4', [], 'saas_plan_quote_price');
  });
  await k.schema.alterTable('gym_branches', t => t.boolean('is_active').notNullable().defaultTo(true));
  await k.schema.alterTable('saas_invoices', t => t.boolean('starts_new_cycle').notNullable().defaultTo(false));

  const starter = ['financial_reports', 'staff', 'branches'];
  const growth = [...starter, 'online_payments', 'classes', 'paid_sessions'];
  const advanced = [...growth, 'multi_branch', 'advanced_analytics'];
  const plan = (pricing_tier, name, price_cents, commission_bps, features, limits) => ({
    pricing_tier, name, price_cents, commission_bps, interval: 'monthly',
    is_active: true, features: JSON.stringify(features), limits: JSON.stringify(limits)
  });

  await k('saas_plans').insert([
    plan(1, 'Starter', 39900, 0, starter, {members: 100, staff: 2, branches: 1}),
    plan(2, 'Growth', 69900, 100, growth, {members: 300, staff: 5, branches: 1}),
    plan(3, 'Advanced', 149900, 50, advanced, {members: 1000, staff: 15, branches: 3}),
    plan(4, 'Enterprise', null, null, advanced, {})
  ]);
}

export async function down(k) {
  await k.raw(`DELETE FROM saas_plans p WHERE p.pricing_tier IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM gym_subscriptions s WHERE s.plan_id=p.id OR s.pending_plan_id=p.id)
    AND NOT EXISTS (SELECT 1 FROM saas_invoices i WHERE i.plan_id=p.id)`);
  // Keep any plans referenced by customers or historical invoices.
  await k('saas_plans').whereNotNull('pricing_tier').update({is_active: false});
  await k.schema.alterTable('saas_plans', t => {
    t.dropChecks(['saas_plan_commission_range', 'saas_pricing_tier_range', 'saas_plan_quote_price']);
    t.dropUnique(['pricing_tier']);
    t.dropColumns('pricing_tier', 'commission_bps');
    t.bigInteger('price_cents').notNullable().alter();
  });
  await k.schema.alterTable('gym_branches', t => t.dropColumn('is_active'));
  await k.schema.alterTable('saas_invoices', t => t.dropColumn('starts_new_cycle'));
}
