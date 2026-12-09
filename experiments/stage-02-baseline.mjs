const users = [];
const orders = [];
const inventory = [];

// This intentionally minimal model accepts input without relational checks.
users.push({ email: "ada@example.test" });
users.push({ email: "ada@example.test" });
orders.push({ userId: 9999 });
inventory.push({ available: -1 });

const usersByEmail = new Set(users.map(({ email }) => email));
console.log(JSON.stringify({
  duplicateRows: users.length - usersByEmail.size,
  orphanOrders: orders.filter(({ userId }) => userId > users.length).length,
  negativeInventoryRows: inventory.filter(({ available }) => available < 0).length,
}));
