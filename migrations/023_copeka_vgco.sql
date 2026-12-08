-- VGCO joins Copeka (Troy 2026-12-08: "Add VGCO to Copeka"). Copeka's sites were seeded once (seed-if-empty only fills an
-- empty region), so a site added later comes in here. Only the copeka schema, and only once its Copeka portfolio exists:
-- a fresh database seeds VGCO with the rest (seed-if-empty.ts). Name and units are placeholders, like the others.
insert into properties(code, name, units, market, portfolio_id, role)
select 'vgco', 'VGCO', 0, 'Copeka', id, 'subject' from portfolios
 where name = 'Copeka' and current_schema() = 'copeka'
on conflict (code) do nothing;
