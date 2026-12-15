import "dotenv/config";
import app from "./src/app.js";
import {startImports} from './src/services/memberImports.service.js';
import {startAccessMaintenance} from './src/services/accessRetention.js';
startImports();
startAccessMaintenance();


const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

