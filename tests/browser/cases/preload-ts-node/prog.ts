import { basename } from "node:path";

enum Size { Small = 1, Large }
const says: string = process.argv[2] ?? "nothing";
console.log(basename(__filename), Size[Size.Large], says);
