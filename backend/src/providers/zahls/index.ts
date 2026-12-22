import { ModuleProvider, Modules } from "@medusajs/framework/utils"

import { ZahlsNurBezahlt } from "./service"

export default ModuleProvider(Modules.PAYMENT, { services: [ZahlsNurBezahlt] })
