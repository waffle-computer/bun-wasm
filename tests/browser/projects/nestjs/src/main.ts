import "reflect-metadata";
import { BadRequestException, Controller, Get, Header, Module, Param, ParseIntPipe, Query } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";

@Controller()
class Items {
  @Get()
  @Header("x-framework", "nestjs")
  index(): string { return "hello"; }

  @Get("items/:id")
  @Header("x-framework", "nestjs")
  item(@Param("id", ParseIntPipe) id: number, @Query("tag") tag?: string): { id: string; tag: string } {
    if (!tag) throw new BadRequestException("tag is required");
    return { id: String(id), tag };
  }
}

@Module({ controllers: [Items] })
class App {}

async function start(): Promise<void> {
  const app = await NestFactory.create(App, { logger: ["error"] });
  await app.listen(Number(process.env.PORT), "127.0.0.1");
}
void start();
