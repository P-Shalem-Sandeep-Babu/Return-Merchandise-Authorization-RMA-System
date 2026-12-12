-- ============================================================================
-- IntelliReturn Enterprise RMA System — Supabase PostgreSQL Schema & Storage
-- Run this in Supabase SQL Editor (https://supabase.com/dashboard/project/_/sql)
-- ============================================================================

-- 1. Users & RBAC Personas
CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'SUPPORT_AGENT', 'ADMIN', 'WAREHOUSE_OPS')),
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  fraud_risk_score INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Products & Atomic Inventory Buckets
CREATE TABLE IF NOT EXISTS public.products (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  brand TEXT,
  category TEXT NOT NULL,
  price NUMERIC(12, 2) NOT NULL DEFAULT 0,
  mrp NUMERIC(12, 2),
  sellable_stock INTEGER NOT NULL DEFAULT 0,
  refurb_stock INTEGER NOT NULL DEFAULT 0,
  scrap_count INTEGER NOT NULL DEFAULT 0,
  return_window_days INTEGER NOT NULL DEFAULT 30,
  is_returnable BOOLEAN NOT NULL DEFAULT TRUE,
  reference_image_url TEXT,
  description TEXT,
  specs JSONB,
  variants JSONB,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Orders
CREATE TABLE IF NOT EXISTS public.orders (
  id TEXT PRIMARY KEY,
  order_number TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  delivered_date DATE NOT NULL,
  total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DELIVERED' CHECK (status IN ('DELIVERED', 'PARTIALLY_RETURNED', 'RETURNED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON public.orders(customer_id);

-- 4. Order Line Items
CREATE TABLE IF NOT EXISTS public.order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES public.products(id),
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL,
  category TEXT NOT NULL,
  unit_price NUMERIC(12, 2) NOT NULL,
  quantity_purchased INTEGER NOT NULL CHECK (quantity_purchased > 0),
  quantity_returned INTEGER NOT NULL DEFAULT 0 CHECK (quantity_returned >= 0),
  is_returnable BOOLEAN NOT NULL DEFAULT TRUE,
  return_window_days INTEGER NOT NULL DEFAULT 30,
  reference_image_url TEXT,
  variant_id TEXT,
  variant_name TEXT
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items(order_id);

-- 5. RMA Requests (with AI Triage & Warehouse Inspection payload)
CREATE TABLE IF NOT EXISTS public.rma_requests (
  id TEXT PRIMARY KEY,
  rma_code TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL REFERENCES public.orders(id),
  order_number TEXT NOT NULL,
  order_item_id TEXT NOT NULL REFERENCES public.order_items(id),
  customer_id TEXT NOT NULL REFERENCES public.users(id),
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES public.products(id),
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL,
  category TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12, 2) NOT NULL,
  refund_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  restocking_fee NUMERIC(12, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (
    status IN (
      'REQUESTED',
      'PENDING_REVIEW',
      'AI_AUTO_APPROVED',
      'APPROVED',
      'REJECTED',
      'IN_TRANSIT',
      'RECEIVED',
      'INSPECTED',
      'RESOLVED'
    )
  ),
  reason_code TEXT NOT NULL CHECK (
    reason_code IN (
      'DAMAGED_IN_TRANSIT',
      'DEFECTIVE',
      'WRONG_ITEM',
      'NOT_AS_DESCRIBED',
      'CHANGED_MIND'
    )
  ),
  customer_notes TEXT NOT NULL DEFAULT '',
  proof_image_url TEXT,
  reference_image_url TEXT,
  variant_name TEXT,
  exchange_variant TEXT,
  tracking_number TEXT NOT NULL DEFAULT 'N/A',
  ai_recommended_action TEXT NOT NULL CHECK (
    ai_recommended_action IN ('AUTO_APPROVE', 'APPROVE_WITH_FEE', 'ESCALATE_HUMAN', 'REJECT')
  ),
  ai_reasoning_summary TEXT NOT NULL DEFAULT '',
  vision_damage_detected BOOLEAN NOT NULL DEFAULT FALSE,
  vision_confidence_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  vision_findings TEXT NOT NULL DEFAULT '',
  fraud_risk_score INTEGER NOT NULL DEFAULT 0,
  cited_policy_clauses JSONB NOT NULL DEFAULT '[]'::jsonb,
  resolution_type TEXT NOT NULL CHECK (
    resolution_type IN ('FULL_REFUND', 'PARTIAL_REFUND', 'REPLACEMENT', 'STORE_CREDIT')
  ),
  warehouse_inspection JSONB,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rma_requests_customer_id ON public.rma_requests(customer_id);
CREATE INDEX IF NOT EXISTS idx_rma_requests_status ON public.rma_requests(status);
CREATE INDEX IF NOT EXISTS idx_rma_requests_rma_code ON public.rma_requests(rma_code);

-- 6. Immutable RMA Audit Trail
CREATE TABLE IF NOT EXISTS public.rma_audit_logs (
  id TEXT PRIMARY KEY,
  rma_id TEXT NOT NULL REFERENCES public.rma_requests(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (
    actor_type IN ('CUSTOMER', 'SYSTEM_AI', 'SUPPORT_AGENT', 'ADMIN', 'WAREHOUSE_OPS')
  ),
  actor_name TEXT NOT NULL,
  remarks TEXT NOT NULL DEFAULT '',
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rma_audit_logs_rma_id ON public.rma_audit_logs(rma_id);

-- 7. Supabase Storage Bucket for Customer Damage Proof Images
INSERT INTO storage.buckets (id, name, public)
VALUES ('rma-proofs', 'rma-proofs', true)
ON CONFLICT (id) DO NOTHING;

-- Allow public read access to uploaded proof images in rma-proofs
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Public read rma-proofs'
  ) THEN
    CREATE POLICY "Public read rma-proofs"
      ON storage.objects FOR SELECT
      USING (bucket_id = 'rma-proofs');
  END IF;
END $$;

-- 8. Row Level Security (RLS)
-- Backend uses SUPABASE_SERVICE_ROLE_KEY which bypasses RLS,
-- while enabling RLS prevents accidental unauthenticated anon key access.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rma_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rma_audit_logs ENABLE ROW LEVEL SECURITY;

-- 9. Policy RAG Vector Store (pgvector)
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.policy_chunks (
  id TEXT PRIMARY KEY,
  section_title TEXT NOT NULL,
  content TEXT NOT NULL,
  embedding vector(768),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.policy_chunks ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.match_policy_chunks(
  query_embedding vector(768),
  match_count INT DEFAULT 3
)
RETURNS TABLE (
  id TEXT,
  section_title TEXT,
  content TEXT,
  similarity DOUBLE PRECISION
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    pc.id,
    pc.section_title,
    pc.content,
    1 - (pc.embedding <=> query_embedding) AS similarity
  FROM public.policy_chunks pc
  WHERE pc.embedding IS NOT NULL
  ORDER BY pc.embedding <=> query_embedding
  LIMIT match_count;
$$;
