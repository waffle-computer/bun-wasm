const HtmlWebpackPlugin = require("html-webpack-plugin");
const MiniCssExtractPlugin = require("mini-css-extract-plugin");

module.exports = {
  entry: "./src/main.ts",
  output: { filename: "[name].[contenthash:8].js", clean: true },
  devtool: "source-map",
  resolve: { extensions: [".ts", ".js"] },
  module: { rules: [{ test: /\.ts$/, use: "ts-loader" }, { test: /\.css$/, use: [MiniCssExtractPlugin.loader, "css-loader"] }] },
  plugins: [new HtmlWebpackPlugin({ title: "Bundled" }), new MiniCssExtractPlugin()],
  devServer: { port: 48231, client: { logging: "none" } },
};
