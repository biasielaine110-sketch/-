import { Clapperboard, Images, Maximize2, Settings2, Shield } from "lucide-react";

export const navigationTools = [
    {
        slug: "canvas",
        icon: Maximize2,
    },
    {
        slug: "director",
        icon: Clapperboard,
    },
    {
        slug: "assets",
        icon: Images,
    },
    {
        slug: "config",
        icon: Settings2,
    },
    {
        slug: "admin",
        icon: Shield,
    },
] as const;

export type NavigationToolSlug = (typeof navigationTools)[number]["slug"];
