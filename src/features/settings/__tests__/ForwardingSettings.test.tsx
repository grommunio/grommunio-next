import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import type { MessageRule } from "microsoft-graph";
import settingsReducer, { loadRules } from "../settingsSlice";
import alertsReducer from "../../alerts/alertsSlice";
import { ForwardingSettings } from "../components/ForwardingSettings";
import * as rulesApi from "../../../api/rules";

vi.mock("../../../api/rules", () => ({ getMessageRules: vi.fn() }));
const api = vi.mocked(rulesApi);

const forwardTo = (address: string): MessageRule => ({
  id: "f", displayName: "Forwarding", sequence: 1, isEnabled: true, conditions: {},
  actions: { redirectTo: [{ emailAddress: { address, name: address } }], stopProcessingRules: false },
});

const setup = async (stored: MessageRule) => {
  const store = configureStore({ reducer: combineReducers({ settings: settingsReducer, alerts: alertsReducer }) });
  api.getMessageRules.mockResolvedValue([stored]);
  await store.dispatch(loadRules() as never);
  let reloaded!: (rules: MessageRule[]) => void;
  api.getMessageRules.mockReturnValue(new Promise(resolve => { reloaded = resolve; }));
  render(<Provider store={store}><ForwardingSettings /></Provider>);
  const address = () => screen.getByRole("textbox") as HTMLInputElement;
  const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  return { address, save, reload: (rules: MessageRule[]) => act(async () => reloaded(rules)) };
};

describe("ForwardingSettings", () => {
  it("keeps what was typed when the rules arrive again unchanged", async () => {
    const { address, save, reload } = await setup(forwardTo("a@x.com"));
    expect(address().value).toBe("a@x.com");
    fireEvent.change(address(), { target: { value: "b@x.com" } });
    await reload([forwardTo("a@x.com")]);
    expect(address().value).toBe("b@x.com");
    expect(save().disabled).toBe(false);
  });

  it("shows a rule that was changed elsewhere", async () => {
    const { address, save, reload } = await setup(forwardTo("a@x.com"));
    await reload([forwardTo("c@x.com")]);
    expect(address().value).toBe("c@x.com");
    expect(save().disabled).toBe(true);
  });
});
