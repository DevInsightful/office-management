create table if not exists order_processors (
  id serial primary key,
  name text not null,
  created_at timestamptz not null default now()
);

create unique index if not exists order_processors_name_lower_idx on order_processors (lower(name));

alter table orders
  add column if not exists processed_by_id integer references order_processors(id) on delete set null;
