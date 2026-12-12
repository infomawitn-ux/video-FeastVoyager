import type { ProviderId } from "../models";
import { cometApiAdapter } from "./cometapi";
import { kieAdapter } from "./kie";
import type { ProviderAdapter } from "./types";

/** سجل المحوّلات — يربط معرّف المزود بتنفيذه */
const ADAPTERS: Record<ProviderId, ProviderAdapter> = {
  kie: kieAdapter,
  cometapi: cometApiAdapter,
};

export function providerById(id: ProviderId): ProviderAdapter {
  return ADAPTERS[id];
}

export type { ProviderAdapter, ProviderKey, GenerateInput, CheckResult, CreateTaskResult } from "./types";
export { ProviderError } from "./types";
