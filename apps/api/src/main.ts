import { createApplication } from "./application";

async function bootstrap() {
  const app = await createApplication();
  await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? "127.0.0.1");
}

void bootstrap();
