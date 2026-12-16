import type { DistributedResearchService } from "../src/services/ai/distributed-research.js"
import "../src/services/ai/research-service.js"

declare module "../src/services/ai/research-service.js" {
  interface ResearchService {
    redis?: Pick<import("redis").RedisClientType, "isReady" | "eval" | "set">
    assertJobOwned?(...args: Parameters<DistributedResearchService["assertJobOwned"]>): ReturnType<DistributedResearchService["assertJobOwned"]>
    assertJobAuthorized?(...args: Parameters<DistributedResearchService["assertJobAuthorized"]>): ReturnType<DistributedResearchService["assertJobAuthorized"]>
    prepareIntent?(...args: Parameters<DistributedResearchService["prepareIntent"]>): ReturnType<DistributedResearchService["prepareIntent"]>
    prepareJob?(...args: Parameters<DistributedResearchService["prepareJob"]>): ReturnType<DistributedResearchService["prepareJob"]>
    persistCheckpoint?(...args: Parameters<DistributedResearchService["persistCheckpoint"]>): ReturnType<DistributedResearchService["persistCheckpoint"]>
  }
}
