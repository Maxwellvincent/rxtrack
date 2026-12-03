import {useReducer,useCallback} from 'react';
const PANELS=new Set(['companion','practice','learn','progress','sources']);
export function lectureWorkspaceReducer(state,name){
 if(!PANELS.has(name)||state.active===name)return state;
 return {active:name,visited:state.visited.includes(name)?state.visited:[...state.visited,name]};
}
export function useLectureWorkspace(initial='practice'){
 const start=PANELS.has(initial)?initial:'practice';
 const [state,dispatch]=useReducer(lectureWorkspaceReducer,{active:start,visited:[start]});
 const activate=useCallback(name=>dispatch(name),[]);
 return [state.active,activate,state.visited];
}
