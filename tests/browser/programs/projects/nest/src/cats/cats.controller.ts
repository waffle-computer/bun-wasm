import { Body, Controller, Get, Param, ParseIntPipe, Post } from "@nestjs/common";
// oxlint-disable-next-line typescript/consistent-type-imports -- Nest reads the class from the metadata of the constructor.
import { CatsService } from "./cats.service";
import { CreateCat } from "./create-cat.dto";

@Controller("cats")
export class CatsController {
  constructor(private readonly cats: CatsService) {}
  @Get() all(): readonly CreateCat[] { return this.cats.all(); }
  @Get(":at") one(@Param("at", ParseIntPipe) at: number): CreateCat { return this.cats.get(at); }
  @Post() add(@Body() cat: CreateCat): { count: number; isCat: boolean } { return { count: this.cats.add(cat), isCat: cat instanceof CreateCat }; }
}
