import { Body, Controller, Get, Param, ParseIntPipe, Post } from "@nestjs/common";
import { CatsService } from "./cats.service";
import { CreateCat } from "./create-cat.dto";

@Controller("cats")
export class CatsController {
  constructor(private readonly cats: CatsService) {}
  @Get() all(): readonly CreateCat[] { return this.cats.all(); }
  @Get(":at") one(@Param("at", ParseIntPipe) at: number): CreateCat { return this.cats.get(at); }
  @Post() add(@Body() cat: CreateCat): { count: number; isCat: boolean } { return { count: this.cats.add(cat), isCat: cat instanceof CreateCat }; }
}
