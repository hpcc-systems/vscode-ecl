import type { ILanguageServerPlugin } from "@sqltools/types";
import { DRIVER_ALIASES } from "../constants";
import HPCCDriver from "./driver";

const plugin: ILanguageServerPlugin = {
    register(server) {
        for (const { value } of DRIVER_ALIASES) {
            server.getContext().drivers.set(value, HPCCDriver);
        }
    }
};

export default plugin;
