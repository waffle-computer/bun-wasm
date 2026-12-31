import { createServer } from "node:http";
import { join } from "node:path";
import compression from "compression";
import express from "express";
import session from "express-session";
import morgan from "morgan";
import multer from "multer";
import { Server } from "socket.io";

const app = express();
app.set("view engine", "ejs");
app.set("views", join(import.meta.dirname, "views"));
app.use(morgan(":method :url :status"));
app.use(compression({ threshold: 100 }));
app.use(express.json());
app.use(session({ secret: "not a secret", resave: false, saveUninitialized: true }));
app.use(express.static(join(import.meta.dirname, "public")));
app.get("/hello/:name", (request, response) => response.render("hello", { name: request.params.name }));
app.get("/count", (request, response) => {
  request.session.count = (request.session.count ?? 0) + 1;
  response.json({ count: request.session.count });
});
app.post("/echo", (request, response) => response.status(201).json({ got: request.body }));
app.post("/upload", multer({ storage: multer.memoryStorage() }).single("file"), (request, response) => response.json({ name: request.file.originalname, size: request.file.size }));
app.get("/fails", async () => { throw new Error("on purpose"); });
app.get("/large", (_, response) => response.type("text").send("many words ".repeat(20_000)));
app.use((request, response) => response.status(404).send(`no ${request.path}`));
app.use((error, _, response, next) => response.headersSent ? next(error) : response.status(500).json({ error: error.message }));

const server = createServer(app);
const io = new Server(server);
io.on("connection", socket => {
  socket.on("say", (text, heard) => {
    io.emit("said", text);
    heard(text.length);
  });
  socket.on("bytes", (bytes, answer) => answer(Buffer.from(bytes).toReversed()));
});
server.listen(48302, () => console.log("listening"));
