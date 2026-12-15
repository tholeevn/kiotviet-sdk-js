/** Released — never edit. Change the schema by adding the next numbered migration. */
const up = `
CREATE TABLE kiotviet_products (
  retailer text NOT NULL,
  id bigint NOT NULL,
  code text NOT NULL,
  barcode text,
  name text NOT NULL,
  full_name text NOT NULL,
  category_id bigint,
  category_name text,
  unit text,
  master_product_id bigint,
  master_unit_id bigint,
  conversion_value numeric NOT NULL DEFAULT 1,
  attributes jsonb NOT NULL DEFAULT '[]',
  has_variants boolean NOT NULL DEFAULT false,
  allows_sale boolean NOT NULL DEFAULT true,
  is_active boolean,
  product_type text,
  base_price bigint NOT NULL DEFAULT 0,
  tax_rate numeric,
  weight numeric,
  created_at timestamptz,
  modified_at timestamptz,
  is_removed boolean NOT NULL DEFAULT false,
  removed_at timestamptz,
  content_hash text NOT NULL,
  raw jsonb NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kiotviet_products_pkey PRIMARY KEY (retailer, id)
);

-- Plain index for now; may become a partial unique index (WHERE NOT is_removed) once live findings confirm codes are not reused.
CREATE INDEX kiotviet_products_code_idx ON kiotviet_products (retailer, code);
CREATE INDEX kiotviet_products_barcode_idx ON kiotviet_products (retailer, barcode);
CREATE INDEX kiotviet_products_master_product_id_idx ON kiotviet_products (retailer, master_product_id);
CREATE INDEX kiotviet_products_modified_at_idx ON kiotviet_products (retailer, modified_at);

CREATE TABLE kiotviet_product_inventories (
  retailer text NOT NULL,
  product_id bigint NOT NULL,
  branch_id bigint NOT NULL,
  on_hand numeric NOT NULL DEFAULT 0,
  reserved numeric NOT NULL DEFAULT 0,
  cost bigint,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kiotviet_product_inventories_pkey PRIMARY KEY (retailer, product_id, branch_id),
  CONSTRAINT kiotviet_product_inventories_product_fkey FOREIGN KEY (retailer, product_id) REFERENCES kiotviet_products (retailer, id) ON DELETE CASCADE
);

CREATE TABLE kiotviet_branches (
  retailer text NOT NULL,
  id bigint NOT NULL,
  code text,
  name text NOT NULL,
  address text,
  phone text,
  modified_at timestamptz,
  is_removed boolean NOT NULL DEFAULT false,
  removed_at timestamptz,
  content_hash text NOT NULL,
  raw jsonb NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kiotviet_branches_pkey PRIMARY KEY (retailer, id)
);

CREATE TABLE kiotviet_users (
  retailer text NOT NULL,
  id bigint NOT NULL,
  user_name text,
  name text,
  phone text,
  is_removed boolean NOT NULL DEFAULT false,
  removed_at timestamptz,
  content_hash text NOT NULL,
  raw jsonb NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kiotviet_users_pkey PRIMARY KEY (retailer, id)
);

CREATE TABLE kiotviet_sale_channels (
  retailer text NOT NULL,
  id bigint NOT NULL,
  name text NOT NULL,
  is_active boolean,
  is_removed boolean NOT NULL DEFAULT false,
  removed_at timestamptz,
  content_hash text NOT NULL,
  raw jsonb NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kiotviet_sale_channels_pkey PRIMARY KEY (retailer, id)
);

CREATE TABLE kiotviet_bank_accounts (
  retailer text NOT NULL,
  id bigint NOT NULL,
  bank_name text,
  account_number text,
  description text,
  modified_at timestamptz,
  is_removed boolean NOT NULL DEFAULT false,
  removed_at timestamptz,
  content_hash text NOT NULL,
  raw jsonb NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kiotviet_bank_accounts_pkey PRIMARY KEY (retailer, id)
);

CREATE TABLE kiotviet_sync_state (
  retailer text NOT NULL,
  resource text NOT NULL,
  cursor_at timestamptz,
  last_run_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  runs_since_full_scan integer NOT NULL DEFAULT 0,
  CONSTRAINT kiotviet_sync_state_pkey PRIMARY KEY (retailer, resource)
);
`;

const down = `
DROP TABLE IF EXISTS kiotviet_sync_state;
DROP TABLE IF EXISTS kiotviet_bank_accounts;
DROP TABLE IF EXISTS kiotviet_sale_channels;
DROP TABLE IF EXISTS kiotviet_users;
DROP TABLE IF EXISTS kiotviet_branches;
DROP TABLE IF EXISTS kiotviet_product_inventories;
DROP TABLE IF EXISTS kiotviet_products;
`;

export const m0001Initial = { id: '0001_initial', up, down } as const;
