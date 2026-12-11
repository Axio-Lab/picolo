const Resolver = require("@forge/resolver").default;
const forgeApi = require("@forge/api");
const jira = require("./jira");
const llm = require("./llm");
const auth = require("./auth");
const quality = require("./quality");
const automate = require("./automate");
const intelligence = require("./intelligence");
const insights = require("./insights");
const agents = require("./agents");
const admin = require("./admin");
const graph = require("./graph");
const { ACTIONS, runCatalogAction, catalogForModel } = require("./actions");
const { startJob, getJob, updateJob } = require("./jobs");
// cap: read | write | build | admin. job: the queued kind that does the work.
const OPS = {
  getSession: { cap: "read", run: session },
  listProjects: { cap: "read", run: (_input, ctx) => jira.listProjects(ctx.actor) },
  listVersions: { cap: "read", run: (input, ctx) => jira.projectVersions(ctx.actor, input.projectKey) },
  getJob: { cap: "read", run: readJob },

  getReleaseReadiness: { cap: "read", run: quality.getReleaseReadiness },
  generateTestCases: { cap: "read", job: "generateTests", requiresAi: true },
  listTests: { cap: "read", run: quality.listTests },
  saveTestCases: { cap: "write", run: quality.saveTestCases },
  deleteTest: { cap: "write", run: quality.deleteTest },
  recordTestResult: { cap: "write", run: quality.recordTestResult },
  linkDefect: { cap: "write", run: quality.linkDefect },
  getTraceability: { cap: "read", run: quality.getTraceability },
  getQualityTrends: { cap: "read", run: quality.qualityTrends },
  getCiSetup: { cap: "build", run: ciSetup },
  rotateCiToken: { cap: "build", run: (_input) => ciSetup({ rotate: true }) },

  startCapture: { cap: "build", run: automate.startCapture },
  stopCapture: { cap: "build", run: automate.stopCapture },
  activeCapture: { cap: "read", run: (_input, ctx) => automate.activeCapture(ctx) },
  listCaptures: { cap: "read", run: automate.listCaptures },
  getCapture: { cap: "read", run: automate.getCapture },
  listActions: { cap: "read", run: () => catalogForModel() },
  learnRecipe: { cap: "build", job: "learnRecipe" },
  saveRecipe: { cap: "build", run: automate.saveRecipe },
  listRecipes: { cap: "read", run: automate.listRecipes },
  setRecipeStatus: { cap: "build", run: automate.setRecipeStatus },
  deleteRecipe: { cap: "build", run: automate.deleteRecipe },
  runRecipe: { cap: "write", run: automate.runRecipe },
  backtestRecipe: { cap: "build", run: automate.backtestRecipe },
  listRuns: { cap: "read", run: automate.listRuns },
  listApprovals: { cap: "read", run: automate.listApprovals },
  decideApproval: { cap: "write", run: automate.decideApproval },

  askContext: { cap: "read", run: intelligence.askContext, job: "ask", requiresAi: true },
  draftContent: { cap: "read", run: intelligence.draftContent, job: "draft", requiresAi: true },
  executeProposal: { cap: "write", run: executeProposal },

  getInsights: { cap: "read", run: insights.getInsights },
  getRecommendation: { cap: "read", run: insights.getRecommendation, job: "recommend" },

  listAgents: { cap: "read", run: agents.listAgents },
