import { useContext } from "react";
import { DashboardContext } from "@/contexts/DashboardContext";
import TotemEditor from "./totem/TotemEditor";
import OccnEditor from "./occn/OccnEditor";
import OcpnEditor from "./ocpn/OcpnEditor";
import OcdfgEditor from "./ocdfg/OcdfgEditor";
import OcelEditor from "./ocel/OcelEditor";

export function EditorView() {
  const { viewMode } = useContext(DashboardContext);

  if (viewMode.type !== 'editor') return null;

  const renderEditor = () => {
    switch (viewMode.component) {
      case 'totem':
        return <TotemEditor />;
      case 'occn':
        return <OccnEditor />;
      case 'ocpn':
        return <OcpnEditor />;
      case 'ocdfg':
        return <OcdfgEditor />;
      case 'ocel':
        return <OcelEditor />;
      default:
        return null;
    }
  };

  return (
    <div className="flex flex-col min-h-0 md:h-screen">
      <div className="flex-1 min-h-0 flex justify-center p-4">
        <div className="w-full min-w-0 max-w-[1600px] min-h-0 flex">
          {renderEditor()}
        </div>
      </div>
    </div>
  );
}

export default EditorView;
