import "./style.css";
const title = "Hello from webpack";
document.body.textContent = title;
void import("./later").then(({ later }) => (document.title = later(title)));
