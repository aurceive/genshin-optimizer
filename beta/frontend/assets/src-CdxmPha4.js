import{o as e}from"./rolldown-runtime-C0FnF6B9.js";import{D as t,L as n,d as r,v as i}from"./src-CzOQzbhE.js";import{At as a,D as o,Ei as s,Fn as c,Ft as l,Jn as u,K as d,On as f,Ri as p,an as m,it as h,mr as g,n as _,on as v,ot as y,pn as b,rn as x,sn as S,tn as C,ut as w,x as T,zn as E}from"./src-DExoi5BN.js";import{t as D}from"./util-CIuJoRXW.js";import{B as O,F as k,L as A,P as j,j as M}from"./index-B9vYCG3o.js";var N=e(s(),1),P=g((0,N.jsx)(`path`,{d:`M16.01 11H4v2h12.01v3L20 12l-3.99-4z`}),`ArrowRightAlt`),F=e(p()),I=e(O());function L(){I.default.send({hitType:`pageview`,page:`/doc`});let{params:{currentTab:e}}=w(`/doc/:currentTab`)??{params:{currentTab:``}};return S(x,{children:[S(f,{container:!0,sx:{px:2,py:1},children:[v(f,{sx:{flexGrow:1},children:v(u,{variant:`h6`,children:`Documentation`})}),v(f,{children:v(u,{variant:`h6`,children:v(a,{color:`info`,children:`Version 3`})})})]}),v(n,{}),v(c,{children:S(f,{container:!0,spacing:1,children:[v(f,{size:{xs:12,md:2},children:v(x,{bgt:`light`,sx:{height:`100%`},children:S(j,{orientation:`vertical`,value:e,"aria-label":`Documentation Navigation`,sx:{borderRight:1,borderColor:`divider`},children:[v(k,{label:`Overview`,value:``,component:M,nativeButton:!1,to:``}),v(k,{label:`Key naming convention`,value:`KeyNaming`,component:M,nativeButton:!1,to:`KeyNaming`}),v(k,{label:v(`code`,{children:`StatKey`}),value:`StatKey`,component:M,nativeButton:!1,to:`StatKey`}),v(k,{label:v(`code`,{children:`ArtifactSetKey`}),value:`ArtifactSetKey`,component:M,nativeButton:!1,to:`ArtifactSetKey`}),v(k,{label:v(`code`,{children:`CharacterKey`}),value:`CharacterKey`,component:M,nativeButton:!1,to:`CharacterKey`}),v(k,{label:v(`code`,{children:`WeaponKey`}),value:`WeaponKey`,component:M,nativeButton:!1,to:`WeaponKey`}),v(k,{label:v(`code`,{children:`MaterialKey`}),value:`MaterialKey`,component:M,nativeButton:!1,to:`MaterialKey`}),v(k,{label:`Version History`,value:`VersionHistory`,component:M,nativeButton:!1,to:`VersionHistory`})]})})}),v(f,{size:{xs:12,md:10},children:v(x,{bgt:`light`,sx:{height:`100%`},children:v(c,{children:v(F.Suspense,{fallback:v(b,{variant:`rectangular`,width:`100%`,height:600}),children:S(y,{children:[v(h,{index:!0,element:v(H,{})}),v(h,{path:`/VersionHistory`,element:v(Y,{})}),v(h,{path:`/MaterialKey`,element:v(J,{})}),v(h,{path:`/ArtifactSetKey`,element:v(G,{})}),v(h,{path:`/WeaponKey`,element:v(q,{})}),v(h,{path:`/CharacterKey`,element:v(K,{})}),v(h,{path:`/StatKey`,element:v(W,{})}),v(h,{path:`/KeyNaming`,element:v(U,{})})]})})})})})]})})]})}var R=`interface IGOOD {
  format: "GOOD" // A way for people to recognize this format.
  version: number // GOOD API version.
  source: string // The app that generates this data.
  characters?: ICharacter[]
  artifacts?: IArtifact[]
  weapons?: IWeapon[]
  materials?: { // Added in version 2
    [key:MaterialKey]: number
  }
}`,z=`interface IArtifact {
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

type SlotKey = "flower" | "plume" | "sands" | "goblet" | "circlet"`,B=`interface IWeapon {
  key: WeaponKey //"CrescentPike"
  level: number //1-90 inclusive
  ascension: number //0-6 inclusive. need to disambiguate 80/90 or 80/80
  refinement: number //1-5 inclusive
  location: CharacterKey | "" //where "" means not equipped.
  lock: boolean //Whether the weapon is locked in game.
}`,V=`interface ICharacter {
  key: CharacterKey //e.g. "Rosaria"
  level: number //1-100 inclusive
  constellation: number //0-6 inclusive
  ascension: number //0-6 inclusive. need to disambiguate 80/90 or 80/80
  talent: { //does not include boost from constellations. 1-15 inclusive
    auto: number
    skill: number
    burst: number
  }
}`;function H(){return S(m,{children:[v(u,{gutterBottom:!0,variant:`h4`,children:`Genshin Open Object Description (GOOD)`}),S(u,{gutterBottom:!0,children:[v(`strong`,{children:`GOOD`}),` is a data format description to map Genshin Data into a parsable JSON. This is intended to be a standardized format to allow Genshin developers/programmers to transfer data without needing manual conversion.`]}),v(u,{gutterBottom:!0,children:`As of version 6.0.0, Genshin Optimizer's database export conforms to this format.`}),v(C,{text:R}),v(`br`,{}),v(u,{gutterBottom:!0,variant:`h4`,children:`Artifact data representation`}),v(C,{text:z}),v(`br`,{}),v(u,{gutterBottom:!0,variant:`h4`,children:`Weapon data representation`}),v(C,{text:B}),v(`br`,{}),v(u,{gutterBottom:!0,variant:`h4`,children:`Character data representation`}),v(C,{text:V})]})}function U(){return S(x,{children:[v(c,{children:v(u,{children:`Key Naming Convention`})}),v(n,{}),S(c,{children:[S(u,{gutterBottom:!0,children:[`The keys in the GOOD format, like Artifact sets, weapon keys, character keys, are all in `,v(`strong`,{children:`PascalCase`}),`. This makes the name easy to derive from the in-game text, assuming no renames occur. If a rename is needed, then the standard will have to increment versions. (Last change was in 1.2 when the Prototype weapons were renamed)`]}),S(u,{gutterBottom:!0,children:[` `,`To derive the PascalKey from a specific name, remove all symbols from the name, and Capitalize each word:`]}),S(u,{children:[v(`code`,{children:`Gladiator's Finale`}),` `,v(P,{sx:{verticalAlign:`bottom`}}),` `,v(`code`,{children:`GladiatorsFinale`})]}),S(u,{children:[v(`code`,{children:`Spirit Locket of Boreas`}),` `,v(P,{sx:{verticalAlign:`bottom`}}),` `,v(`code`,{children:`SpiritLocketOfBoreas`})]}),S(u,{children:[v(`code`,{children:`"The Catch"`}),` `,v(P,{sx:{verticalAlign:`bottom`}}),` `,v(`code`,{children:`TheCatch`})]})]})]})}function W(){let{t:e}=l(`statKey_gen`),t=`type StatKey\n  = ${[`hp`,`hp_`,`atk`,`atk_`,`def`,`def_`,`eleMas`,`enerRech_`,`heal_`,`critRate_`,`critDMG_`,`physical_dmg_`,`anemo_dmg_`,`geo_dmg_`,`electro_dmg_`,`hydro_dmg_`,`pyro_dmg_`,`cryo_dmg_`,`dendro_dmg_`].map(t=>`"${t}" //${e(t)}${D(t)}`).join(`
  | `)}`;return S(m,{children:[v(u,{gutterBottom:!0,variant:`h4`,children:`StatKey`}),v(C,{text:t})]})}function G(){let{t:e}=l(`artifactNames_gen`),t=`type ArtifactSetKey\n  = ${[...new Set(d)].sort().map(t=>`"${t}" //${e(`artifactNames_gen:${t}`)}`).join(`
  | `)}`;return S(m,{children:[v(u,{gutterBottom:!0,variant:`h4`,children:`ArtifactSetKey`}),v(C,{text:t})]})}function K(){let{t:e}=l(`charNames_gen`),t=i(),{gender:n}=r(),a=`type CharacterKey\n  = ${[...new Set(T)].sort().map(r=>`"${r}" //${e(`charNames_gen:${o(t.chars.LocationToCharacterKey(r),n)}`)}`).join(`
  | `)}`;return S(m,{children:[v(u,{gutterBottom:!0,variant:`h4`,children:`CharacterKey`}),v(C,{text:a})]})}function q(){let{t:e}=l(`weaponNames_gen`),t=`type WeaponKey\n  = ${[...new Set(_)].sort().map(t=>`"${t}" //${e(`weaponNames_gen:${t}`)}`).join(`
  | `)}`;return S(m,{children:[v(u,{gutterBottom:!0,variant:`h4`,children:`WeaponKey`}),v(C,{text:t})]})}function J(){let{t:e}=l(`material_gen`),n=`type MaterialKey\n  = ${Object.keys(t.material).sort().map(t=>`"${t}" // ${e(`${t}.name`)}`).join(`
  | `)}`;return S(m,{children:[v(u,{gutterBottom:!0,variant:`h4`,children:`MaterialKey`}),S(u,{gutterBottom:!0,children:[`The item names are taken from the english translation, and then converted into`,` `,v(A,{component:M,to:`KeyNaming`,children:v(`code`,{children:`PascalCase`})}),`.`]}),v(C,{text:n})]})}function Y(){return S(E,{sx:{display:`flex`,flexDirection:`column`,gap:2},children:[v(u,{gutterBottom:!0,variant:`h4`,children:`Version History`}),S(x,{children:[v(c,{children:v(u,{children:`Version 1`})}),v(n,{}),v(c,{children:S(u,{children:[`Created general `,v(`code`,{children:`IGOOD`}),` format with character, weapon, artifact fields.`]})})]}),S(x,{children:[v(c,{children:v(u,{children:`Version 2`})}),v(n,{}),v(c,{children:S(u,{children:[`Adds `,v(`code`,{children:`materials`}),` field to `,v(`code`,{children:`IGOOD`}),`. All other fields remain the same. V2 is backwards compatible with V1.`]})})]}),S(x,{children:[v(c,{children:v(u,{children:`Version 3`})}),v(n,{}),v(c,{children:S(u,{children:[`Adds new fields to `,v(`code`,{children:`IArtifact`}),` to represent new in-game properties, store initial rolls for reroll information, and help differentiate between 3 and 4-line starts for 5* artifacts. All other fields remain the same. V3 is backwards compatible with V2.`,v(`br`,{}),`New fields for `,v(`code`,{children:`IArtifact`}),`:`,` `,v(`code`,{children:`totalRolls, astralMark, elixirCrafted, unactivatedSubstats`}),v(`br`,{}),`New field for `,v(`code`,{children:`ISubstat`}),`: `,v(`code`,{children:`initialValue`})]})})]})]})}export{L as default};