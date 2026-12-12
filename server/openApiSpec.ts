export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'IntelliReturn — Enterprise AI-Powered RMA API',
    version: '2.0.0',
    description:
      'Production-grade Return Merchandise Authorization (RMA) REST API with strict Finite State Machine lifecycle, RBAC, Supabase persistence, Multimodal Gemini AI Triage, RAG Policy Citations, and Atomic Warehouse Inventory.',
  },
  servers: [{ url: '/', description: 'Current Server' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
  },
  paths: {
    '/api/health': {
      get: {
        tags: ['System'],
        summary: 'Health check & active storage backend mode',
        responses: { 200: { description: 'OK' } },
      },
    },
    '/api/bootstrap': {
      get: {
        tags: ['System'],
        summary: 'Fetch workspace personas and UI configuration from backend',
        responses: { 200: { description: 'Bootstrap configuration' } },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate with email & password',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'JWT token & user profile' }, 401: { description: 'Invalid credentials' } },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user account',
        responses: { 201: { description: 'Account created' }, 409: { description: 'Email already exists' } },
      },
    },
    '/api/auth/workspace-switch': {
      post: {
        tags: ['Auth'],
        summary: 'Switch sandbox workspace persona by userId or role',
        responses: { 200: { description: 'JWT token & user profile' } },
      },
    },
    '/api/shop/products': {
      get: {
        tags: ['Storefront'],
        summary: 'List all storefront products with live sellable stock',
        responses: { 200: { description: 'Catalog product list' } },
      },
    },
    '/api/customer/orders': {
      post: {
        tags: ['Customer'],
        security: [{ bearerAuth: [] }],
        summary: 'Place a storefront order (atomically decrements sellable_stock and delivers order)',
        responses: { 201: { description: 'Order created' }, 409: { description: 'Insufficient stock' } },
      },
      get: {
        tags: ['Customer'],
        security: [{ bearerAuth: [] }],
        summary: 'List customer orders with live return eligibility flags',
        responses: { 200: { description: 'List of orders' } },
      },
    },
    '/api/customer/rma/simulate': {
      post: {
        tags: ['Customer'],
        security: [{ bearerAuth: [] }],
        summary: 'Pre-submit AI policy, restocking fee, fast-track, and Store Credit +10% retention simulator',
        responses: { 200: { description: 'Simulated payout & matched RAG policies' } },
      },
    },
    '/api/customer/rma': {
      get: {
        tags: ['Customer'],
        security: [{ bearerAuth: [] }],
        summary: 'List customer RMAs',
        responses: { 200: { description: 'List of RMAs' } },
      },
      post: {
        tags: ['Customer'],
        security: [{ bearerAuth: [] }],
        summary: 'Create RMA with optional proof photo and run Multimodal AI Triage + Policy RAG',
        responses: { 201: { description: 'RMA created & triaged' }, 409: { description: 'Ineligible item' } },
      },
    },
    '/api/customer/rma/{id}/ship': {
      post: {
        tags: ['Customer'],
        security: [{ bearerAuth: [] }],
        summary: 'Mark an approved RMA as shipped (IN_TRANSIT)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'RMA transitioned to IN_TRANSIT' }, 409: { description: 'Invalid state transition' } },
      },
    },
    '/api/customer/rma/{id}/slip': {
      get: {
        tags: ['Customer'],
        security: [{ bearerAuth: [] }],
        summary: 'Download PDF packing slip with scannable ISO-18004 QR code',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'application/pdf' } },
      },
    },
    '/api/admin/analytics': {
      get: {
        tags: ['Admin / Support'],
        security: [{ bearerAuth: [] }],
        summary: 'Executive return analytics & AI auto-approval KPIs',
        responses: { 200: { description: 'Analytics summary' } },
      },
    },
    '/api/admin/rma/queue': {
      get: {
        tags: ['Admin / Support'],
        security: [{ bearerAuth: [] }],
        summary: 'Filterable RMA triage queue',
        parameters: [{ name: 'filter', in: 'query', schema: { type: 'string', enum: ['ALL', 'PENDING_REVIEW', 'AI_AUTO_APPROVED', 'HIGH_RISK'] } }],
        responses: { 200: { description: 'Queue list' } },
      },
    },
    '/api/admin/rma/{id}': {
      get: {
        tags: ['Admin / Support'],
        security: [{ bearerAuth: [] }],
        summary: 'Full RMA detail with AI assessment and audit trail',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'RMA detail' } },
      },
    },
    '/api/admin/rma/{id}/decide': {
      post: {
        tags: ['Admin / Support'],
        security: [{ bearerAuth: [] }],
        summary: 'Approve or reject RMA and adjust restocking fee',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Updated RMA' }, 409: { description: 'Invalid state transition or optimistic lock conflict' } },
      },
    },
    '/api/warehouse/rma': {
      get: {
        tags: ['Warehouse Ops'],
        security: [{ bearerAuth: [] }],
        summary: 'List active inbound RMAs expected at receiving dock',
        responses: { 200: { description: 'Inbound RMAs' } },
      },
    },
    '/api/warehouse/rma/{code}': {
      get: {
        tags: ['Warehouse Ops'],
        security: [{ bearerAuth: [] }],
        summary: 'Lookup RMA by barcode/RMA code and SKU inventory',
        parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'RMA + SKU inventory' } },
      },
    },
    '/api/warehouse/rma/{id}/receive': {
      post: {
        tags: ['Warehouse Ops'],
        security: [{ bearerAuth: [] }],
        summary: 'Check in physical package at Dock Gate 4B (RECEIVED)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'RMA marked RECEIVED' }, 409: { description: 'Invalid state transition' } },
      },
    },
    '/api/warehouse/rma/{id}/ai-assist': {
      post: {
        tags: ['Warehouse Ops'],
        security: [{ bearerAuth: [] }],
        summary: 'Warehouse AI Co-Pilot (supports JSON notes or multipart with optional unboxingImage)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'AI disposition & vendor claim recommendation' } },
      },
    },
    '/api/warehouse/rma/{id}/inspect': {
      post: {
        tags: ['Warehouse Ops'],
        security: [{ bearerAuth: [] }],
        summary: 'Complete physical inspection, update inventory atomically, and resolve RMA',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'RMA resolved & inventory updated' }, 409: { description: 'Invalid state transition or optimistic lock conflict' } },
      },
    },
  },
};
