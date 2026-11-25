// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import { deleteConfirmClosed, deleteMessages } from "../mailSlice";

// Plural forms used by the delete confirmation:
// t("{{count}} messages will be deleted permanently_one")
// t("{{count}} messages will be deleted permanently_other")
// t("{{count}} messages will be moved to Deleted Items_one")
// t("{{count}} messages will be moved to Deleted Items_other")

// Answers requestDelete, in the main view as well as in a message window
const DeleteConfirmDialog = () => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const request = useTypeSelector(state => state.mail.deleteConfirm);
  const count = request?.ids.length || 0;
  return (
    <ConfirmDialog
      open={Boolean(request)}
      title={request?.hard ? t("Delete permanently?") : t("Delete messages?")}
      description={request?.hard ?
        t("{{count}} messages will be deleted permanently", { count }) + " " + t("This cannot be undone.") :
        t("{{count}} messages will be moved to Deleted Items", { count })}
      confirmLabel={t("Delete")}
      destructive
      onConfirm={() => request && dispatch(deleteMessages({ ids: request.ids, permanent: request.permanent }))}
      onClose={() => dispatch(deleteConfirmClosed())}
    />
  );
};

export default DeleteConfirmDialog;
