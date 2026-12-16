// Compiles the sources on the fly when running without a build (e.g., tests)
require("@babel/register").default({extensions: [".ts", ".js"]});
