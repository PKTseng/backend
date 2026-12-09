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
const internalError = errorResponse("An unexpected server error occurred", "internal_error");
const orderCreated = jsonResponse("Order created", schemaRef("Order"));

export const openApi = {
  openapi: "3.1.1",
  info: { title: "System Design Lab API", version: "0.3.0" },
  paths: {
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
    "/api/orders/{id}": {
      get: {
        operationId: "getOrder",
        summary: "Retrieve an order by ID",
        parameters: [{ name: "id", in: "path", required: true, schema: positiveInteger }],
        responses: {
          200: jsonResponse("The requested order", schemaRef("Order")),
          400: invalidRequest,
          404: errorResponse("Order does not exist", "not_found"),
          500: internalError,
        },
      },
    },
    "/api/orders": {
      post: {
        operationId: "createOrder",
        summary: "Create an order containing one product",
        description: "Uses the current product price and leaves inventory unchanged.",
        requestBody: { required: true, content: { "application/json": { schema: schemaRef("CreateOrder") } } },
        responses: {
          201: {
            ...orderCreated,
            headers: { ...orderCreated.headers, Location: { description: "Relative URL of the order", schema: { type: "string" } } },
          },
          400: invalidRequest,
          404: errorResponse("User or product does not exist", "not_found"),
          413: errorResponse("JSON body exceeds 16 KiB", "payload_too_large"),
          415: errorResponse("Unsupported media type, charset or content encoding", "unsupported_media_type"),
          500: internalError,
        },
      },
    },
  },
  components: {
    schemas: {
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
      OrderItem: {
        type: "object",
        additionalProperties: false,
        required: ["productId", "quantity", "unitPriceCents"],
        properties: { productId: positiveInteger, quantity: positiveInteger, unitPriceCents: nonnegativeInteger },
      },
      CreateOrder: {
        type: "object",
        additionalProperties: false,
        required: ["userId", "productId", "quantity"],
        properties: { userId: positiveInteger, productId: positiveInteger, quantity: positiveInteger },
      },
    },
  },
};
