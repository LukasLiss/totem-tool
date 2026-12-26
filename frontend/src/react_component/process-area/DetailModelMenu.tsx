import { Workflow } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { PROCESS_AREA_DETAIL_MODEL_LABELS, type ProcessAreaDetailModel } from './detailModel';

/** The control pill's choice of the model opened process areas show. */
export function DetailModelMenu({
  value,
  onChange,
}: {
  value: ProcessAreaDetailModel;
  onChange: (model: ProcessAreaDetailModel) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-9 w-9 rounded-full"
          data-totem-control
          title={`Opened areas show: ${PROCESS_AREA_DETAIL_MODEL_LABELS[value]}`}
          aria-label="Model shown in opened areas"
        >
          <Workflow className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      {/* Its events bubble to the canvas, where data-totem-control keeps them from panning. */}
      <DropdownMenuContent align="end" data-totem-control>
        <DropdownMenuLabel className="text-xs text-muted-foreground">Opened areas show</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => onChange(next as ProcessAreaDetailModel)}
        >
          {Object.entries(PROCESS_AREA_DETAIL_MODEL_LABELS).map(([model, label]) => (
            <DropdownMenuRadioItem key={model} value={model}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
