// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { Box } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import logoDefault from "../../res/grommunio_logo_default.svg";
import logoLight from "../../res/grommunio_logo_light.svg";

type GrommunioLogoProps = {
  height?: number;
  iconOnly?: boolean;
};

// The official artwork, never recoloured. The mark takes up the left 159 of
// the 620x140 logo, so the icon is the same file cut off after it.
const GrommunioLogo = ({ height = 28, iconOnly = false }: GrommunioLogoProps) => {
  const theme = useTheme();
  const src = theme.palette.mode === "dark" ? logoLight : logoDefault;
  const width = height * (iconOnly ? 159 : 620) / 140;

  return (
    <Box role="img" aria-label="grommunio" sx={{ width, height, overflow: "hidden", flexShrink: 0 }}>
      <Box component="img" src={src} alt="" draggable={false} sx={{ display: "block", height, width: height * 620 / 140, maxWidth: "none" }} />
    </Box>
  );
};

export default GrommunioLogo;
