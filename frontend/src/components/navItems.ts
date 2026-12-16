/**
 * The pages of the sidebar's sections, shared by the sidebar (nav-*.tsx) and
 * the top bar's command menu (CommandField), so the two list the same pages
 * under the same names and icons.
 */
import { CircleDot, ChartScatter, Database, FileCode2, GitCompareArrows, Image as ImageIcon, Layers, Network, Table2, TextAlignStart, Users, Workflow } from "lucide-react"
import { BoxesArrowRight, CausalNet, CausalNetAlert, CircleDotAlert, DirectlyFollowsAlert, WorkflowAlert } from "@/components/icons/totem-icons"
import type { AnalysisComponent, ConformanceComponent, EditorComponent } from "@/contexts/DashboardContext"

type NavIcon = typeof Workflow

export const projectItems = [
  { id: "modelAssets", label: "Model Assets", icon: Database },
  { id: "imageAssets", label: "Images", icon: ImageIcon },
  { id: "queryAssets", label: "SQL Queries", icon: FileCode2 },
  { id: "processAreaAssets", label: "Process Areas", icon: Layers },
] as const;

export const analysisItems: { id: AnalysisComponent; label: string; icon: NavIcon }[] = [
  { id: 'processArea', label: 'Process Area', icon: Network },
  { id: 'totemMiner', label: 'TOTeM Miner', icon: Workflow },
  { id: 'occn', label: 'OCCN', icon: CausalNet },
  { id: 'ocPetriNet', label: 'OC Petri Net', icon: CircleDot },
  { id: 'ocdfg', label: 'OC-DFG', icon: BoxesArrowRight },
  { id: 'variants', label: 'Variants', icon: TextAlignStart },
  { id: 'dottedChart', label: 'OC Dotted Chart', icon: ChartScatter },
  { id: 'sqlQuery', label: 'SQL Queries', icon: Database },
  { id: 'orgaMining', label: 'Organizational Mining', icon: Users },
];

export const conformanceItems: {
  id: ConformanceComponent;
  label: string;
  icon: NavIcon;
}[] = [
  { id: "totem", label: "TOTeM Conformance", icon: WorkflowAlert },
  { id: "occn", label: "OCCN Conformance", icon: CausalNetAlert },
  { id: "ocdfg", label: "OC-DFG Conformance", icon: DirectlyFollowsAlert },
  { id: "ocpnReplay", label: "OCPN Flattened Replay", icon: CircleDotAlert },
  { id: "ocAlignment", label: "OC Alignments", icon: GitCompareArrows },
];

export const editorItems: { id: EditorComponent; label: string; icon: NavIcon }[] = [
  { id: 'totem', label: 'TOTeM Model', icon: Workflow },
  { id: 'occn', label: 'OC Causal Net', icon: CausalNet },
  { id: 'ocpn', label: 'OC Petri Net', icon: CircleDot },
  { id: 'ocdfg', label: 'OC-DFG', icon: BoxesArrowRight },
  { id: 'ocel', label: 'OCEL Editor', icon: Table2 },
];
