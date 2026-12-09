export const DEFAULT_PRODUCT_LIMIT = 20;
export const MAX_PRODUCT_LIMIT = 100;
export const MAX_SQL_INTEGER = 2_147_483_647;

const positiveInteger = { type: "integer", minimum: 1, maximum: MAX_SQL_INTEGER };
const nonnegativeInteger = { type: "integer", minimum: 0, maximum: MAX_SQL_INTEGER };

function schemaRef(name: string) {
  return { $ref: `#/components/schemas/${name}` };
}

function jsonResponse(description: string, schema: object) {
  return {
    description,
    headers: { "X-Request-Id": { description: "Request identifier", schema: { type: "string", format: "uuid" } } },
    content: { "application/json": { schema } },
  };
}

function errorResponse(description: string, code: string) {
  return jsonResponse(description, {
    type: "object",
    additionalProperties: false,
    required: ["error"],
    properties: { error: { type: "string", enum: [code] } },
  });
}

const invalidRequest = errorResponse("Invalid path, query or JSON body", "invalid_request");
const unauthorized = errorResponse("Missing, invalid or expired bearer token", "unauthorized");
const forbidden = errorResponse("Authenticated user does not own this resource", "forbidden");
const internalError = errorResponse("An unexpected server error occurred", "internal_error");
const orderCreated = jsonResponse("Order created", schemaRef("Order"));
const bearerSecurity = [{ bearerAuth: [] }];

export const openApi = {
  openapi: "3.1.1",
  info: { title: "System Design Lab API", version: "0.12.0" },
  paths: {
    "/api/auth/register": {
      post: {
        operationId: "registerUser",
        summary: "Register a local lab user with an scrypt-hashed password",
        requestBody: { required: true, content: { "application/json": { schema: schemaRef("Credentials") } } },
        responses: {
          201: jsonResponse("Registered user", schemaRef("AuthUser")),
          400: invalidRequest,
          409: errorResponse("Email is already registered", "email_taken"),
          413: errorResponse("JSON body exceeds 16 KiB", "payload_too_large"),
          415: errorResponse("Unsupported media type, charset or content encoding", "unsupported_media_type"),
          500: internalError,
        },
      },
    },
    "/api/auth/login": {
      post: {
        operationId: "loginUser",
        summary: "Authenticate with email and password to obtain an opaque session bearer token",
        requestBody: { required: true, content: { "application/json": { schema: schemaRef("Credentials") } } },
        responses: {
          200: jsonResponse("Session established", schemaRef("LoginResponse")),
          400: invalidRequest,
          401: errorResponse("Invalid email or password", "invalid_credentials"),
          500: internalError,
        },
      },
    },
    "/api/auth/me": {
      get: {
        operationId: "getCurrentUser",
        summary: "Return the authenticated user for the supplied bearer token",
        security: bearerSecurity,
        responses: {
          200: jsonResponse("Authenticated user", schemaRef("AuthUser")),
          401: unauthorized,
          500: internalError,
        },
      },
    },
    "/api/auth/logout": {
      post: {
        operationId: "logoutUser",
        summary: "Revoke the current bearer session token",
        security: bearerSecurity,
        responses: {
          204: { description: "Session revoked" },
          401: unauthorized,
          500: internalError,
        },
      },
    },
    "/api/products": {
      get: {
        operationId: "listProducts",
        summary: "List products ordered by ID",
        parameters: [
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: MAX_PRODUCT_LIMIT, default: DEFAULT_PRODUCT_LIMIT },
          },
          {
            name: "afterId",
            in: "query",
            description: "Return products with IDs larger than this cursor",
            schema: { ...nonnegativeInteger, default: 0 },
          },
        ],
        responses: { 200: jsonResponse("A page of products", schemaRef("ProductPage")), 400: invalidRequest, 500: internalError },
      },
    },
    "/api/products/{id}": {
      get: {
        operationId: "getProduct",
        summary: "Retrieve a single product with Redis cache-aside (X-Cache: HIT|MISS|BYPASS)",
        parameters: [{ name: "id", in: "path", required: true, schema: positiveInteger }],
        responses: {
          200: jsonResponse("Product details", schemaRef("Product")),
          400: invalidRequest,
          404: errorResponse("Product does not exist", "not_found"),
          500: internalError,
        },
      },
      patch: {
        operationId: "updateProductPrice",
        summary: "Update product price in PostgreSQL and invalidate its Redis cache entry",
        security: bearerSecurity,
        parameters: [{ name: "id", in: "path", required: true, schema: positiveInteger }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["priceCents"],
                properties: { priceCents: nonnegativeInteger },
              },
            },
          },
        },
        responses: {
          200: jsonResponse("Updated product", schemaRef("Product")),
          400: invalidRequest,
          401: unauthorized,
          404: errorResponse("Product does not exist", "not_found"),
          500: internalError,
        },
      },
    },
    "/api/orders": {
      get: {
        operationId: "listMyOrders",
        summary: "List orders owned by the authenticated user",
        security: bearerSecurity,
        parameters: [
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: MAX_PRODUCT_LIMIT, default: DEFAULT_PRODUCT_LIMIT },
          },
          {
            name: "afterId",
            in: "query",
            schema: { ...nonnegativeInteger, default: 0 },
          },
          {
            name: "status",
            in: "query",
            description: "Optional status filter backed by composite index (user_id, status, id)",
            schema: { type: "string", enum: ["pending", "paid", "cancelled"] },
          },
        ],
        responses: {
          200: jsonResponse("A page of the caller's orders", schemaRef("OrderPage")),
          400: invalidRequest,
          401: unauthorized,
          500: internalError,
        },
      },
      post: {
        operationId: "createOrder",
        summary: "Create an order and atomically reserve inventory in a single transaction",
        description: "Derives userId from the authenticated session, atomically decrements inventory via conditional UPDATE, and snapshots current product price.",
        security: bearerSecurity,
        requestBody: { required: true, content: { "application/json": { schema: schemaRef("CreateOrder") } } },
        responses: {
          201: {
            ...orderCreated,
            headers: { ...orderCreated.headers, Location: { description: "Relative URL of the order", schema: { type: "string" } } },
          },
          400: invalidRequest,
          401: unauthorized,
          404: errorResponse("Product does not exist", "not_found"),
          409: errorResponse("Available inventory is lower than requested quantity", "insufficient_inventory"),
          413: errorResponse("JSON body exceeds 16 KiB", "payload_too_large"),
          415: errorResponse("Unsupported media type, charset or content encoding", "unsupported_media_type"),
          500: internalError,
        },
      },
    },
    "/api/orders/{id}": {
      get: {
        operationId: "getOrder",
        summary: "Retrieve an order owned by the authenticated user",
        security: bearerSecurity,
        parameters: [{ name: "id", in: "path", required: true, schema: positiveInteger }],
        responses: {
          200: jsonResponse("The requested order", schemaRef("Order")),
          400: invalidRequest,
          401: unauthorized,
          403: forbidden,
          404: errorResponse("Order does not exist", "not_found"),
          500: internalError,
        },
      },
    },
    "/api/orders/{id}/cancel": {
      post: {
        operationId: "cancelOrder",
        summary: "Cancel a pending order owned by the authenticated user and restore inventory",
        security: bearerSecurity,
        parameters: [{ name: "id", in: "path", required: true, schema: positiveInteger }],
        responses: {
          200: jsonResponse("Cancelled order", schemaRef("Order")),
          400: invalidRequest,
          401: unauthorized,
          403: forbidden,
          404: errorResponse("Order does not exist", "not_found"),
          409: errorResponse("Order is already cancelled or paid", "order_not_cancellable"),
          500: internalError,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description: "Opaque server-side session token returned by POST /api/auth/login",
      },
    },
    schemas: {
      Credentials: {
        type: "object",
        additionalProperties: false,
        required: ["email", "password"],
        properties: {
          email: { type: "string", format: "email" },
          password: { type: "string", minLength: 8, maxLength: 128 },
        },
      },
      AuthUser: {
        type: "object",
        additionalProperties: false,
        required: ["id", "email"],
        properties: { id: positiveInteger, email: { type: "string" } },
      },
      LoginResponse: {
        type: "object",
        additionalProperties: false,
        required: ["token", "expiresAt", "user"],
        properties: {
          token: { type: "string" },
          expiresAt: { type: "string", format: "date-time" },
          user: schemaRef("AuthUser"),
        },
      },
      Product: {
        type: "object",
        additionalProperties: false,
        required: ["id", "sku", "name", "priceCents", "available"],
        properties: {
          id: positiveInteger,
          sku: { type: "string" },
          name: { type: "string" },
          priceCents: nonnegativeInteger,
          available: nonnegativeInteger,
        },
      },
      ProductPage: {
        type: "object",
        additionalProperties: false,
        required: ["items", "nextAfterId"],
        properties: {
          items: { type: "array", items: schemaRef("Product"), maxItems: MAX_PRODUCT_LIMIT },
          nextAfterId: { ...positiveInteger, type: ["integer", "null"] },
        },
      },
      Order: {
        type: "object",
        additionalProperties: false,
        required: ["id", "userId", "status", "items"],
        properties: {
          id: positiveInteger,
          userId: positiveInteger,
          status: { type: "string", enum: ["pending", "paid", "cancelled"] },
          items: { type: "array", items: schemaRef("OrderItem") },
        },
      },
      OrderPage: {
        type: "object",
        additionalProperties: false,
        required: ["items", "nextAfterId"],
        properties: {
          items: { type: "array", items: schemaRef("Order"), maxItems: MAX_PRODUCT_LIMIT },
          nextAfterId: { ...positiveInteger, type: ["integer", "null"] },
        },
      },
      OrderItem: {
        type: "object",
        additionalProperties: false,
        required: ["productId", "quantity", "unitPriceCents"],
        properties: { productId: positiveInteger, quantity: positiveInteger, unitPriceCents: nonnegativeInteger },
      },
      CreateOrder: {
        type: "object",
        additionalProperties: false,
        required: ["productId", "quantity"],
        properties: { productId: positiveInteger, quantity: positiveInteger },
      },
    },
  },
};
