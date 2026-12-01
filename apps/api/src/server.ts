import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { buildApp } from "./app.js";
import { schema } from "./db/index.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const db = drizzle(postgres(url), { schema });

const port = Number(process.env.PORT ?? 3000);
const app = buildApp({ db });
app.listen({ port, host: "0.0.0.0" }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
