import { ChevronDown, ChevronRight } from "lucide-react";

type CapabilityGroupHeaderProps = {
    title: string;
    count: number;
    collapsed: boolean;
    onToggle: () => void;
};

export function CapabilityGroupHeader({ title, count, collapsed, onToggle }: CapabilityGroupHeaderProps) {
    return (
        <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-stone-50 dark:hover:bg-stone-900"
            onClick={onToggle}
            aria-expanded={!collapsed}
        >
            {collapsed ? <ChevronRight className="size-4 shrink-0 text-stone-400" /> : <ChevronDown className="size-4 shrink-0 text-stone-400" />}
            <span className="text-sm font-medium text-stone-800 dark:text-stone-100">{title}</span>
            <span className="text-xs text-stone-400">{count}</span>
        </button>
    );
}
