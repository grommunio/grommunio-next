// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { needsOutline } from "../categories";

type CategoryDotProps = {
  color: string;
  size?: number;
  sx?: SxProps<Theme>;
};

const CategoryDot = ({ color, size = 12, sx }: CategoryDotProps) => (
  <Box
    sx={[{
      width: size,
      height: size,
      borderRadius: "50%",
      bgcolor: color,
      flexShrink: 0,
      boxSizing: "border-box",
      // Light mode keeps the plain dot, pale presets are fine on white
      border: theme => theme.palette.mode === "dark" && needsOutline(color, theme.palette.background.paper) ? `1px solid ${theme.palette.text.secondary}` : "none",
    }, ...(Array.isArray(sx) ? sx : [sx])]}
  />
);

export default CategoryDot;
