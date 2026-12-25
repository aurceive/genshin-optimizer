import{n as e,s as t}from"./prop-types-C98rxrTl.js";import{C as n,It as r,Zt as i,g as a}from"./src-GtpJzj1j.js";import{At as o,D as s,Dn as c,Ft as l,Hn as u,K as d,Oa as f,Rr as p,Sn as m,Wa as h,cn as g,in as _,it as v,jn as y,mn as b,n as x,on as S,ot as C,rn as w,sn as T,tn as E,ut as D,x as O}from"./src-DGFmOmTA.js";import{Ei as k,di as A,hi as j,lt as M,xi as N,zi as P}from"./index-BnKOlTd7.js";var F=t(e((e=>{var t=p();Object.defineProperty(e,"__esModule",{value:!0}),e.default=void 0;var n=t(w()),r=f();e.default=(0,n.default)((0,r.jsx)(`path`,{d:`M16.01 11H4v2h12.01v3L20 12l-3.99-4z`}),`ArrowRightAlt`)}))()),I=t(h()),L=t(P());function R(){L.default.send({hitType:`pageview`,page:`/doc`});let{params:{currentTab:e}}=D(`/doc/:currentTab`)??{params:{currentTab:``}};return g(_,{children:[g(m,{container:!0,sx:{px:2,py:1},children:[T(m,{item:!0,flexGrow:1,children:T(u,{variant:`h6`,children:`Documentation`})}),T(m,{item:!0,children:T(u,{variant:`h6`,children:T(o,{color:`info`,children:`Version 3`})})})]}),T(i,{}),T(c,{children:g(m,{container:!0,spacing:1,children:[T(m,{item:!0,xs:12,md:2,children:T(_,{bgt:`light`,sx:{height:`100%`},children:g(j,{orientation:`vertical`,value:e,"aria-label":`Documentation Navigation`,sx:{borderRight:1,borderColor:`divider`},children:[T(N,{label:`Overview`,value:``,component:A,to:``}),T(N,{label:`Key naming convention`,value:`KeyNaming`,component:A,to:`KeyNaming`}),T(N,{label:T(`code`,{children:`StatKey`}),value:`StatKey`,component:A,to:`StatKey`}),T(N,{label:T(`code`,{children:`ArtifactSetKey`}),value:`ArtifactSetKey`,component:A,to:`ArtifactSetKey`}),T(N,{label:T(`code`,{children:`CharacterKey`}),value:`CharacterKey`,component:A,to:`CharacterKey`}),T(N,{label:T(`code`,{children:`WeaponKey`}),value:`WeaponKey`,component:A,to:`WeaponKey`}),T(N,{label:T(`code`,{children:`MaterialKey`}),value:`MaterialKey`,component:A,to:`MaterialKey`}),T(N,{label:`Version History`,value:`VersionHistory`,component:A,to:`VersionHistory`})]})})}),T(m,{item:!0,xs:12,md:10,children:T(_,{bgt:`light`,sx:{height:`100%`},children:T(c,{children:T(I.Suspense,{fallback:T(b,{variant:`rectangular`,width:`100%`,height:600}),children:g(C,{children:[T(v,{index:!0,element:T(U,{})}),T(v,{path:`/VersionHistory`,element:T(X,{})}),T(v,{path:`/MaterialKey`,element:T(Y,{})}),T(v,{path:`/ArtifactSetKey`,element:T(K,{})}),T(v,{path:`/WeaponKey`,element:T(J,{})}),T(v,{path:`/CharacterKey`,element:T(q,{})}),T(v,{path:`/StatKey`,element:T(G,{})}),T(v,{path:`/KeyNaming`,element:T(W,{})})]})})})})})]})})]})}var z=`interface IGOOD {
  format: "GOOD" // A way for people to recognize this format.
  version: number // GOOD API version.
  source: string // The app that generates this data.
  characters?: ICharacter[]
  artifacts?: IArtifact[]
  weapons?: IWeapon[]
  materials?: { // Added in version 2
    [key:MaterialKey]: number
  }
}`,B=`interface IArtifact {
  setKey: SetKey //e.g. "GladiatorsFinale"
  slotKey: SlotKey //e.g. "plume"
  level: number //0-20 inclusive
  rarity: number //1-5 inclusive
  mainStatKey: StatKey
  location: CharacterKey|"" //where "" means not equipped.
  lock: boolean //Whether the artifact is locked in game.
  substats: ISubstat[]
  // Below are new to GOOD 3
  totalRolls?: number // 3-9 for valid 5* artifacts; includes starting rolls
  astralMark?: boolean // Favorite star in-game
  elixirCrafted?: boolean // Flag for if the artifact was created using Sanctifying Elixir. This guarantees the main stat + 2 additional rolls on the first 2 substats
  unactivatedSubstats?: ISubstat[] // Unactivated substat(s). Once a substat is activated, it should be moved to \`substats\` instead
}

interface ISubstat {
  key: StatKey //e.g. "critDMG_"
  value: number //e.g. 19.4
  // Below is new to GOOD 3
  initialValue?: number // Initial roll of the artifact, if it is known. This includes the first roll of this stat, even if it was not revealed initially e.g. from \`unactivatedSubstats\`
}

type SlotKey = "flower" | "plume" | "sands" | "goblet" | "circlet"`,V=`interface IWeapon {
  key: WeaponKey //"CrescentPike"
  level: number //1-90 inclusive
  ascension: number //0-6 inclusive. need to disambiguate 80/90 or 80/80
  refinement: number //1-5 inclusive
  location: CharacterKey | "" //where "" means not equipped.
  lock: boolean //Whether the weapon is locked in game.
}`,H=`interface ICharacter {
  key: CharacterKey //e.g. "Rosaria"
  level: number //1-100 inclusive
  constellation: number //0-6 inclusive
  ascension: number //0-6 inclusive. need to disambiguate 80/90 or 80/80
  talent: { //does not include boost from constellations. 1-15 inclusive
    auto: number
    skill: number
    burst: number
  }
}`;function U(){return g(S,{children:[T(u,{gutterBottom:!0,variant:`h4`,children:`Genshin Open Object Description (GOOD)`}),g(u,{gutterBottom:!0,children:[T(`strong`,{children:`GOOD`}),` is a data format description to map Genshin Data into a parsable JSON. This is intended to be a standardized format to allow Genshin developers/programmers to transfer data without needing manual conversion.`]}),T(u,{gutterBottom:!0,children:`As of version 6.0.0, Genshin Optimizer's database export conforms to this format.`}),T(E,{text:z}),T(`br`,{}),T(u,{gutterBottom:!0,variant:`h4`,children:`Artifact data representation`}),T(E,{text:B}),T(`br`,{}),T(u,{gutterBottom:!0,variant:`h4`,children:`Weapon data representation`}),T(E,{text:V}),T(`br`,{}),T(u,{gutterBottom:!0,variant:`h4`,children:`Character data representation`}),T(E,{text:H})]})}function W(){return g(_,{children:[T(c,{children:T(u,{children:`Key Naming Convention`})}),T(i,{}),g(c,{children:[g(u,{gutterBottom:!0,children:[`The keys in the GOOD format, like Artifact sets, weapon keys, character keys, are all in `,T(`strong`,{children:`PascalCase`}),`. This makes the name easy to derive from the in-game text, assuming no renames occur. If a rename is needed, then the standard will have to increment versions. (Last change was in 1.2 when the Prototype weapons were renamed)`]}),g(u,{gutterBottom:!0,children:[` `,`To derive the PascalKey from a specific name, remove all symbols from the name, and Capitalize each word:`]}),g(u,{children:[T(`code`,{children:`Gladiator's Finale`}),` `,T(F.default,{sx:{verticalAlign:`bottom`}}),` `,T(`code`,{children:`GladiatorsFinale`})]}),g(u,{children:[T(`code`,{children:`Spirit Locket of Boreas`}),` `,T(F.default,{sx:{verticalAlign:`bottom`}}),` `,T(`code`,{children:`SpiritLocketOfBoreas`})]}),g(u,{children:[T(`code`,{children:`"The Catch"`}),` `,T(F.default,{sx:{verticalAlign:`bottom`}}),` `,T(`code`,{children:`TheCatch`})]})]})]})}function G(){let{t:e}=l(`statKey_gen`),t=`type StatKey\n  = ${[`hp`,`hp_`,`atk`,`atk_`,`def`,`def_`,`eleMas`,`enerRech_`,`heal_`,`critRate_`,`critDMG_`,`physical_dmg_`,`anemo_dmg_`,`geo_dmg_`,`electro_dmg_`,`hydro_dmg_`,`pyro_dmg_`,`cryo_dmg_`,`dendro_dmg_`].map(t=>`"${t}" //${e(t)}${M(t)}`).join(`
  | `)}`;return g(S,{children:[T(u,{gutterBottom:!0,variant:`h4`,children:`StatKey`}),T(E,{text:t})]})}function K(){let{t:e}=l(`artifactNames_gen`),t=`type ArtifactSetKey\n  = ${[...new Set(d)].sort().map(t=>`"${t}" //${e(`artifactNames_gen:${t}`)}`).join(`
  | `)}`;return g(S,{children:[T(u,{gutterBottom:!0,variant:`h4`,children:`ArtifactSetKey`}),T(E,{text:t})]})}function q(){let{t:e}=l(`charNames_gen`),t=n(),{gender:r}=a(),i=`type CharacterKey\n  = ${[...new Set(O)].sort().map(n=>`"${n}" //${e(`charNames_gen:${s(t.chars.LocationToCharacterKey(n),r)}`)}`).join(`
  | `)}`;return g(S,{children:[T(u,{gutterBottom:!0,variant:`h4`,children:`CharacterKey`}),T(E,{text:i})]})}function J(){let{t:e}=l(`weaponNames_gen`),t=`type WeaponKey\n  = ${[...new Set(x)].sort().map(t=>`"${t}" //${e(`weaponNames_gen:${t}`)}`).join(`
  | `)}`;return g(S,{children:[T(u,{gutterBottom:!0,variant:`h4`,children:`WeaponKey`}),T(E,{text:t})]})}function Y(){let{t:e}=l(`material_gen`),t=`type MaterialKey\n  = ${Object.keys(r.material).sort().map(t=>`"${t}" // ${e(`${t}.name`)}`).join(`
  | `)}`;return g(S,{children:[T(u,{gutterBottom:!0,variant:`h4`,children:`MaterialKey`}),g(u,{gutterBottom:!0,children:[`The item names are taken from the english translation, and then converted into`,` `,T(k,{component:A,to:`KeyNaming`,children:T(`code`,{children:`PascalCase`})}),`.`]}),T(E,{text:t})]})}function X(){return g(y,{display:`flex`,flexDirection:`column`,gap:2,children:[T(u,{gutterBottom:!0,variant:`h4`,children:`Version History`}),g(_,{children:[T(c,{children:T(u,{children:`Version 1`})}),T(i,{}),T(c,{children:g(u,{children:[`Created general `,T(`code`,{children:`IGOOD`}),` format with character, weapon, artifact fields.`]})})]}),g(_,{children:[T(c,{children:T(u,{children:`Version 2`})}),T(i,{}),T(c,{children:g(u,{children:[`Adds `,T(`code`,{children:`materials`}),` field to `,T(`code`,{children:`IGOOD`}),`. All other fields remain the same. V2 is backwards compatible with V1.`]})})]}),g(_,{children:[T(c,{children:T(u,{children:`Version 3`})}),T(i,{}),T(c,{children:g(u,{children:[`Adds new fields to `,T(`code`,{children:`IArtifact`}),` to represent new in-game properties, store initial rolls for reroll information, and help differentiate between 3 and 4-line starts for 5* artifacts. All other fields remain the same. V3 is backwards compatible with V2.`,T(`br`,{}),`New fields for `,T(`code`,{children:`IArtifact`}),`:`,` `,T(`code`,{children:`totalRolls, astralMark, elixirCrafted, unactivatedSubstats`}),T(`br`,{}),`New field for `,T(`code`,{children:`ISubstat`}),`: `,T(`code`,{children:`initialValue`})]})})]})]})}export{R as default};