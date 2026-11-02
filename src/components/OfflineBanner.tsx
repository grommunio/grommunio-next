// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Collapse, Typography } from "@mui/material";
import { CloudOffOutlined } from "@mui/icons-material";
import { useTranslation } from "react-i18next";
import useOnline from "../hooks/useOnline";

const OfflineBanner = () => {
  const { t } = useTranslation();
  const online = useOnline();

  return (
    <Collapse in={!online} unmountOnExit>
      <Box role="status" sx={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 1, px: 2, py: 0.5, bgcolor: "warning.main", color: "warning.contrastText" }}>
        <CloudOffOutlined fontSize="small" />
        <Typography variant="body2">{t("You're offline. Changes are not saved until the connection is back.")}</Typography>
      </Box>
    </Collapse>
  );
};

export default OfflineBanner;
