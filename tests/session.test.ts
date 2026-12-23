import test from "node:test";
import assert from "node:assert/strict";
import {complete, type Session} from "../apps/dashboard/src/session.ts";
test("one final report requires a closed session with every distinct cycle complete",()=>{
  const s: Session={id:"demo-hour",mode:"fixture",runIds:["a","b"],expected:2,startUtc:"2026-12-23T12:00Z",endUtc:"2026-12-23T13:00Z"};
  assert.ok(complete(s,2));
  assert.ok(!complete(s,1));
  for(const changes of [{stop:true},{active:"b"},{expected:3},{endUtc:undefined},{runIds:["a","a"]}]){
    assert.ok(!complete({...s,...changes},2));
  }
});
