import { expect, it } from "vitest";
// @ts-expect-error Standalone Node CLI helper
import { prepareAgenda } from "../../scripts/agenda-profile.mjs";

const event = { id:"instance", recurring_event_id:"series-one", summary:"Weekly", start:"2027-01-03T09:00:00-08:00",status:"confirmed" };
const first = {series:"series-one",title:"Weekly",project:"A",preparedBy:"Editor"};
const second = {...first,series:"series-two",project:"B",preparedBy:"Producer"};

it("keeps separate formats and agents for same-title calls", () => {
  const make = (e: typeof event, text:string) => prepareAgenda([first,second],e,text,0);
  expect(make(event,"Shots")).toMatchObject({project:"A",body:"Shots",preparedBy:"Editor",eventKey:"google:instance"});
  expect(make({...event,recurring_event_id:"series-two"},"Decisions")).toMatchObject({project:"B",body:"Decisions",preparedBy:"Producer"});
});
it("refuses declined, canceled, ambiguous or unmatched calls", () => {
  for (const update of [{status:"cancelled"},{my_response_status:"declined"},{summary:"Different"}, {recurring_event_id:"other"}])
    expect(() => prepareAgenda([first], {...event,...update},"Draft",0)).toThrow();
  expect(() => prepareAgenda([first,first],event,"Draft",0)).toThrow();
  expect(() => prepareAgenda([first],event,"Draft",Date.parse(event.start))).toThrow();
});

it("supports one-off and recurring meetings on request without a saved profile", () => {
  const once = {...event, recurring_event_id: undefined};
  const body = "Decision\nWhich direction should we take?";
  expect(prepareAgenda(null, once, body, 0, {preparedBy:"Agent"}))
    .toMatchObject({project:"", body, preparedBy:"Agent", eventKey:"google:instance"});
  expect(prepareAgenda(null, event, body, 0, {preparedBy:"Agent", project:"Studio"}))
    .toMatchObject({project:"Studio", eventKey:"google:instance"});
  expect(() => prepareAgenda([first], once, body, 0, {preparedBy:"Agent"})).toThrow();
  for (const update of [{id:""}, {status:"cancelled"}, {my_response_status:"declined"}, {start:"2027-01-03"}])
    expect(() => prepareAgenda(null, {...once,...update}, body, 0, {preparedBy:"Agent"})).toThrow();
});
