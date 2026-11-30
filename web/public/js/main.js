import { refreshSession } from "./core/auth.js";
import { renderRoute, startRouter, updateAuthChrome } from "./core/router.js";
import "./pages/admin-panel.js";
import "./pages/account.js";
import "./pages/common-games.js";
import "./pages/create-account.js";
import "./pages/group.js";
import "./pages/import.js";
import "./pages/login.js";
import "./pages/user.js";

async function bootstrap() {
    await refreshSession();
    updateAuthChrome();
    renderRoute();
}

startRouter();
void bootstrap();
