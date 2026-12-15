export async function up(knex) {
  await knex.schema.alterTable('gym_branches', table => {
    table.string('town', 150).nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('gym_branches', table => {
    table.dropColumn('town');
  });
}
