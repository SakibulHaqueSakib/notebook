import { expect, it } from 'vitest';
import { mergePapers } from './papers';
import type { PaperCard } from '../shared/types';
const card = (key: string, doi: string): PaperCard => ({
  id:null,title:'Invented study',authors:[],year:2030,venue:'',doi,zoteroKeys:[{groupId:null,key}],citekeys:[],status:null,tags:[],why:'',added:null,hasNotes:false,newNotes:false,zoteroLink:null,
});
it('merges DOI copies and title/year copies without bridging distinct DOI values', () => {
  const result=mergePapers([card('AAA00001',''),card('AAA00002','10.5555/first'),card('AAA00003','HTTPS://DOI.ORG/10.5555/FIRST'),card('AAA00004','10.5555/second')]);
  expect(result).toHaveLength(2);
  expect(result.map(p=>p.zoteroKeys.length).sort()).toEqual([1,3]);
});
