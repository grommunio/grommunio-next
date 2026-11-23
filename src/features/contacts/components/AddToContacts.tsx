// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { IconButton, Tooltip } from "@mui/material";
import { PersonAddAltOutlined } from "@mui/icons-material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { loadContactFolders, selectContactAddresses } from "../contactsSlice";
import { loadCategories, selectOwnAddress } from "../../mail/mailSlice";
import { contactFromAddress } from "../contactUtils";
import ContactEditor from "./ContactEditor";

type Person = { name?: string | null; address?: string | null };

// Own address and people already saved are not offered, as far as the contacts are loaded
export function useCanAddContact(address?: string | null): boolean {
  const own = useTypeSelector(selectOwnAddress);
  const known = useTypeSelector(selectContactAddresses);
  const lower = (address || "").toLowerCase();
  return Boolean(lower) && lower !== own?.toLowerCase() && !known.has(lower);
}

// The contact editor for somebody known only by name and address
export const NewContactDialog = ({ name, address, onClose }: Person & { onClose: () => void }) => {
  const dispatch = useTypeDispatch();
  const foldersLoaded = useTypeSelector(state => state.contacts.foldersLoaded);
  const categoriesLoaded = useTypeSelector(state => state.mail.categoriesLoaded);
  const contact = useMemo(() => contactFromAddress(name, address || ""), [name, address]);

  // The editor offers folders and categories, People may not have been open yet
  useEffect(() => {
    if (!foldersLoaded) dispatch(loadContactFolders());
    if (!categoriesLoaded) dispatch(loadCategories());
  }, []);

  return <ContactEditor contact={contact} onClose={onClose} />;
};

const AddToContactsButton = ({ name, address }: Person) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const offered = useCanAddContact(address);

  if (!offered && !open) return null;
  return <>
    <Tooltip title={t("Add to contacts")}>
      <IconButton size="small" onClick={e => { e.stopPropagation(); setOpen(true); }} aria-label={t("Add to contacts")} sx={{ p: 0.25, flexShrink: 0 }}>
        <PersonAddAltOutlined sx={{ fontSize: 16 }} />
      </IconButton>
    </Tooltip>
    {open && <NewContactDialog name={name} address={address} onClose={() => setOpen(false)} />}
  </>;
};

export default AddToContactsButton;
