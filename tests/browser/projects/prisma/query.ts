import { Prisma, PrismaClient } from "@prisma/client";

const db = new PrismaClient();
await db.message.create({ data: { key: "greeting", value: "hello" } });
await db.message.update({ where: { key: "greeting" }, data: { value: "good morning" } });
try {
  await db.message.create({ data: { key: "greeting", value: "again" } });
} catch (error) {
  console.log(error instanceof Prisma.PrismaClientKnownRequestError ? error.code : error);
}
console.log(await db.message.findMany());
await db.$disconnect();
