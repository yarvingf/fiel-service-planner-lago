-- Cierre operativo diario por cuadrilla (0013).
-- Requiere 0001-0012 aplicados.
-- Ejecutar completo en: Supabase Dashboard > SQL Editor > New query > Run.
--
-- Almacena el formato de cierre/control del Plan del día por cuadrilla:
--   Fecha | Campo | C# | Actividad | Plan | Real | Porcentaje (%) | Ponderación | TNP (Hrs) | Clasific | Observaciones
--
-- Una fila por (fecha, cuadrilla_id), con id determinista `${fecha}|${cuadrilla_id}`.

create table public.cierres_cuadrilla (
  id text primary key,
  fecha date not null,
  cuadrilla_id uuid not null references public.cuadrillas (id) on delete cascade,
  campo text not null default '',
  numero_cuadrilla text not null default '',
  actividad text not null default '',
  plan integer not null default 0,
  real integer not null default 0,
  ponderaciones jsonb not null default '[]'::jsonb,
  tnp_horas double precision not null default 0,
  clasificacion text not null default '' check (clasificacion in ('', 'Lancha', 'Mal tiempo', 'Otros')),
  observaciones text not null default '',
  actualizado_en timestamptz not null default now(),
  unique (fecha, cuadrilla_id)
);

create index cierres_cuadrilla_fecha_idx on public.cierres_cuadrilla (fecha);

alter table public.cierres_cuadrilla enable row level security;

create policy "cierres_cuadrilla_select" on public.cierres_cuadrilla
  for select to authenticated using (true);
create policy "cierres_cuadrilla_escritura" on public.cierres_cuadrilla
  for all to authenticated using (public.es_planificador()) with check (public.es_planificador());
