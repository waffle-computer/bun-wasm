import { Injectable, NotFoundException, type OnApplicationShutdown } from "@nestjs/common";
import type { CreateCat } from "./create-cat.dto";

@Injectable()
export class CatsService implements OnApplicationShutdown {
  private readonly cats: CreateCat[] = [];
  add(cat: CreateCat): number { return this.cats.push(cat); }
  all(): readonly CreateCat[] { return this.cats; }
  get(at: number): CreateCat {
    const cat = this.cats[at];
    if (!cat) throw new NotFoundException(`no cat ${at}`);
    return cat;
  }
  onApplicationShutdown(signal?: string): void { console.log(`bye after ${signal}`); }
}
