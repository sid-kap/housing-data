import { useMemo, useState } from "react"

import { useMediaQuery } from "@react-hook/media-query"
import { OrderedMap } from "immutable"
import ContainerDimensions from "react-container-dimensions"
import { useQueries } from "react-query"
import { Vega } from "react-vega"
import { Spec, Transforms, expressionFunction } from "vega"

import { makeMetroOptions } from "lib/MetroPlots"
import MultiSelect from "lib/MultiSelect"
import { DownloadData, makeOptions } from "lib/PlotsTemplate"
import { Page } from "lib/common_elements"
import { useFetch } from "lib/queries"
import {
  HcdDataInfo,
  usePerCapitaInput,
  usePreferHcdDataInput,
} from "lib/selects"
import { scoreFnWithPopulation } from "lib/utils"

const MAX_YEAR = 2025

/**
 * Returns a pair (year ranges, first year not in a range)
 */
function getYearRanges(grouping: string): [Array<[number, number]>, number] {
  if (grouping === "none") {
    return [[], 1980]
  } else if (grouping === "five_years") {
    return [
      [
        [1980, 1984],
        [1985, 1989],
        [1990, 1994],
        [1995, 1999],
        [2000, 2004],
        [2005, 2009],
        [2010, 2014],
        [2015, 2019],
      ],
      2020,
    ]
  } else {
    throw new Error(`Grouping type ${grouping} unknown`)
  }
}

/**
 * If grouping == "five_years", returns a mapping from each year to
 * the middle year of the bucket the year gets mapped to.
 *
 * If grouping == "none", returns a mapping from each year to itself.
 */
function makeYearBuckets(
  grouping: string
): Array<{ year: Date; binned_year: Date }> {
  const [yearRanges, firstNonRangeYear] = getYearRanges(grouping)

  const yearBuckets = []
  for (const [minYear, maxYear] of yearRanges) {
    for (let year = minYear; year <= maxYear; year++) {
      const middleYear = (minYear + maxYear) / 2
      yearBuckets.push({
        year: year,
        binned_year: middleYear,
      })
    }
  }
  for (let year = firstNonRangeYear; year <= MAX_YEAR; year++) {
    yearBuckets.push({
      year: year,
      binned_year: year,
    })
  }

  return yearBuckets
}

function getYearTickValues(grouping) {
  if (grouping === "none") {
    return null
  } else if (grouping === "five_years") {
    return [1982, 1987, 1992, 1997, 2002, 2007, 2012, 2017, 2020, 2024]
  }
}

function makeYearToRangeStringMapping(grouping: string): Map<number, string> {
  const yearRanges = getYearRanges(grouping)[0]

  const mapping = new Map()

  for (const [minYear, maxYear] of yearRanges) {
    const middleYear = (minYear + maxYear) / 2
    mapping[middleYear] = `${minYear}-${maxYear}`
  }

  return mapping
}

const yearRangeAllMapping = makeYearToRangeStringMapping("five_years")

/*eslint @typescript-eslint/no-unused-vars: ["error", { "argsIgnorePattern": "^_" }]*/
expressionFunction("yearRangeAllFormat", function (datum, _) {
  return yearRangeAllMapping[datum] || datum.toString()
})

/*eslint @typescript-eslint/no-unused-vars: ["error", { "argsIgnorePattern": "^_" }]*/
expressionFunction("yearFormat", function (datum, _) {
  return datum.toString()
})

function spec(
  width: number,
  height: number,
  perCapita: boolean,
  preferHcdData: boolean,
  grouping: string,
  isWide: boolean
): Spec {
  const plotWidth = Math.min(width * 0.92, 936)

  const yField = perCapita ? "total_units_per_capita_per_1000" : "total_units"
  const yTitle = perCapita
    ? "Units permitted per 1000 residents per year"
    : "Units permitted per year"
  const yTickCount = perCapita ? 10 : { signal: "ceil(height / 40)" }

  const yearFormatFn = {
    five_years: "yearRangeAllFormat",
    none: "yearFormat",
  }[grouping]

  const transforms: Transforms[] = []
  if (preferHcdData) {
    // We don't have value data in the HCD dataset, so only do the substitution for buildings and units.
    for (const type of ["bldgs", "units"]) {
      for (const suffix of ["", "_per_capita"]) {
        const prefix = `total_${type}`
        transforms.push({
          type: "formula",
          expr: `datum['${prefix}_hcd${suffix}'] || datum['${prefix}${suffix}'] || 0`,
          as: `${prefix}${suffix}`,
        })
      }
    }
  }
  transforms.push(
    ...([
      {
        type: "formula",
        expr: "1000 * datum['total_units_per_capita']",
        as: "total_units_per_capita_per_1000",
      },
      // Look up "binned_year" for each year.
      // i.e. if grouping == "five_years", the middle year of the 5-year range,
      // if grouping == "none", the year itself.
      {
        type: "lookup",
        from: "year_buckets",
        key: "year",
        fields: ["year"],
        values: ["binned_year"],
        default: MAX_YEAR,
      },
      {
        type: "aggregate",
        groupby: ["name", "binned_year"],
        ops: ["mean"],
        fields: [yField],
        as: ["y_value"],
      },
    ] as Transforms[])
  )

  const color = { scale: "color", field: "name" }
  const x = { scale: "x", field: "binned_year" }
  const y = { scale: "y", field: "y_value" }
  const tooltip = {
    signal: `{
      "binned_year": ${yearFormatFn}(datum.binned_year),
      "Mean of ${yField}": format(datum.y_value, ""),
      "name": datum.name
    }`,
  }

  // Upward shifts (in pixels) to try when a label doesn't fit at its ideal position.
  const labelShifts = Array.from(
    { length: Math.ceil(0.75 * plotWidth) },
    (_, i) => i
  )

  return {
    width: plotWidth,
    height: 0.75 * plotWidth,
    autosize: {
      type: "fit",
      contains: "padding",
    },
    background: "white",
    padding: 5,
    style: "cell",
    usermeta: { embedOptions: { renderer: "svg" } },
    data: [
      { name: "table" },
      { name: "year_buckets", values: makeYearBuckets(grouping) },
      { name: "binned", source: "table", transform: transforms },
      {
        name: "points",
        source: "binned",
        transform: [{ type: "filter", expr: "isValid(datum.y_value)" }],
      },
      {
        name: "last_points",
        source: "points",
        transform: [
          {
            type: "window",
            groupby: ["name"],
            sort: { field: "binned_year", order: "descending" },
            ops: ["row_number"],
            as: ["rank"],
          },
          { type: "filter", expr: "datum.rank === 1" },
        ],
      },
    ],
    scales: [
      {
        name: "x",
        type: "linear",
        domain: { data: "binned", field: "binned_year" },
        range: [0, { signal: "width" }],
        nice: false,
        zero: false,
      },
      {
        name: "y",
        type: "linear",
        // TODO make this configurable
        domain: perCapita ? [0, 20] : { data: "points", field: "y_value" },
        range: [{ signal: "height" }, 0],
        nice: !perCapita,
        zero: true,
      },
      {
        name: "color",
        type: "ordinal",
        domain: { data: "binned", field: "name", sort: true },
        range: "category",
      },
    ],
    axes: [
      // Grid lines only
      {
        scale: "y",
        orient: "left",
        gridScale: "x",
        grid: true,
        tickCount: yTickCount,
        domain: false,
        labels: false,
        ticks: false,
        aria: false,
        maxExtent: 0,
        minExtent: 0,
        zindex: 0,
      },
      {
        scale: "x",
        orient: "bottom",
        title: "Year",
        grid: false,
        values: getYearTickValues(grouping) ?? undefined,
        tickCount: { signal: "ceil(width / 40)" },
        labelOverlap: isWide ? "greedy" : false,
        labelAngle: isWide ? 0 : 45,
        labelAlign: isWide ? undefined : "left",
        labelBaseline: "top",
        labelFlush: isWide,
        encode: {
          labels: {
            update: { text: { signal: `${yearFormatFn}(datum.value)` } },
          },
        },
        zindex: 0,
      },
      {
        scale: "y",
        orient: "left",
        title: yTitle,
        grid: false,
        tickCount: yTickCount,
        titleFontSize: 13,
        labelFontSize: 14,
        labelOverlap: true,
        titleAngle: 0,
        titleX: -50,
        titleY: -13,
        titleAlign: "left",
        zindex: 0,
      },
    ],
    marks: [
      {
        type: "group",
        from: {
          facet: { name: "place_series", data: "binned", groupby: "name" },
        },
        encode: {
          update: {
            width: { field: { group: "width" } },
            height: { field: { group: "height" } },
          },
        },
        marks: [
          {
            type: "line",
            style: "line",
            clip: true,
            from: { data: "place_series" },
            sort: { field: "datum.binned_year" },
            encode: {
              update: {
                x,
                y,
                stroke: color,
                defined: { signal: "isValid(datum.y_value)" },
                tooltip,
              },
            },
          },
        ],
      },
      {
        type: "symbol",
        style: "point",
        clip: true,
        from: { data: "points" },
        encode: { update: { x, y, fill: color, tooltip } },
      },
      // Invisible text at each label's ideal position, next to the last point.
      // It anchors the visible labels below, and since it doesn't depend on
      // their layout, it lets autosize reserve space for them on the right.
      {
        name: "label_anchors",
        type: "text",
        from: { data: "last_points" },
        interactive: false,
        aria: false,
        encode: {
          update: {
            x: { ...x, offset: 6 },
            // Keep labels of places that are above the top of the plot in view
            y: { signal: "max(0, scale('y', datum.y_value))" },
            text: { field: "name" },
            align: { value: "left" },
            baseline: { value: "middle" },
            opacity: { value: 0 },
          },
        },
      },
      {
        type: "text",
        from: { data: "label_anchors" },
        encode: {
          update: {
            text: { field: "text" },
            fill: { scale: "color", field: "datum.name" },
          },
        },
        transform: [
          {
            type: "label",
            // The label transform skips labels whose anchor starts outside of
            // this size, so include the strip where our anchors start.
            size: { signal: "[width + 20, height]" },
            // Place labels from bottom to top, moving each one up until it's
            // clear of those below it. This keeps labels in the same vertical
            // order as their points, and off of the x-axis.
            sort: { field: "datum.y", order: "descending" },
            // "bottom" with a negative offset is inside the anchor's bottom
            // edge, so increasingly negative offsets slide the label upward.
            anchor: ["middle", ...labelShifts.map(() => "bottom" as const)],
            offset: [0, ...labelShifts.map((shift) => -(shift + 1))],
            padding: null, // let labels extend past the edge of the plot
            avoidBaseMark: false,
          },
        ],
      },
    ],
  }
}

function addPathPrefixes(options: any[], prefix: string): any[] {
  return options.map(({ value, ...rest }) => ({
    value: prefix + "/" + value,
    ...rest,
  }))
}

function makeAllOptions(statesList, metrosList, countiesList, placesList) {
  const [msaOptions, csaOptions, cmaOptions]: [any, any, any] =
    makeMetroOptions(metrosList)[0]
  if (!(typeof msaOptions === "object" && msaOptions.name === "MSAs")) {
    throw new Error("first element makeMetroOptions is not MSAs")
  }
  if (!(typeof csaOptions === "object" && csaOptions.name === "CSAs")) {
    throw new Error("second element makeMetroOptions is not CSAs")
  }
  const stateOptions: any[] = makeOptions(statesList)[0]
  const countyOptions: any[] = makeOptions(countiesList)[0]
  const placeOptions: any[] = makeOptions(placesList)[0]

  // TODO maybe fix this jank
  for (const item of stateOptions) {
    item.type = "state"
  }
  for (const item of countyOptions) {
    item.type = "county"
  }
  for (const item of placeOptions) {
    item.type = "place"
  }
  for (const item of msaOptions.items) {
    item.type = "msa"
  }
  for (const item of csaOptions.items) {
    item.type = "csa"
  }
  for (const item of cmaOptions.items) {
    // For now color CMAs the same as MSAs, since they're basically
    // the same thing. TODO maybe make this less hacky
    item.type = "msa"
  }

  return [
    {
      groupName: "Places",
      items: addPathPrefixes(placeOptions, "places_data"),
    },
    {
      groupName: "Counties",
      items: addPathPrefixes(countyOptions, "counties_data"),
    },
    {
      groupName: "MSAs",
      items: addPathPrefixes(
        msaOptions.items.concat(cmaOptions.items),
        "metros_data"
      ),
    },
    {
      groupName: "CSAs",
      items: addPathPrefixes(csaOptions.items, "metros_data"),
    },
    {
      groupName: "States",
      items: addPathPrefixes(stateOptions, "states_data"),
    },
  ]
}

function selectedItemClassFn(item) {
  if (item.type === "place") {
    return "bg-green-400"
  }
  if (item.type === "county") {
    return "bg-yellow-400"
  }
  if (item.type === "msa") {
    return "bg-pink-500"
  }
  if (item.type === "csa") {
    return "bg-purple-500"
  }
  if (item.type === "state") {
    return "bg-blue-500"
  }
  return "bg-blue-700"
}

function getData(path: string): object {
  return window.fetch(path).then(async (res) => await res.json())
}

function combineDatas(datas) {
  const data = datas
    .flatMap((d) => d.data ?? [])
    .filter((d) => parseInt(d.year) <= MAX_YEAR)

  return data
}

type Option = {
  value: number
  path: string
  has_ca_hcd_data: boolean
}

const fuzzysortOptions = {
  keys: ["name", "alt_name"],
  threshold: -10000,
  scoreFn: scoreFnWithPopulation,
}

export default function Home(): JSX.Element {
  const { data: statesListResponse } = useFetch("/states_list.json")
  const { data: metrosListResponse } = useFetch("/metros_list.json")
  const { data: countiesListResponse } = useFetch("/counties_list.json")
  const { data: placesListResponse } = useFetch("/places_list.json")

  const [selectedLocations, setSelectedLocations] = useState(
    OrderedMap<string, Option>()
  )

  const options = useMemo(
    () =>
      makeAllOptions(
        statesListResponse || [],
        metrosListResponse || [],
        countiesListResponse || [],
        placesListResponse || []
      ),
    [
      statesListResponse,
      metrosListResponse,
      countiesListResponse,
      placesListResponse,
    ]
  )

  const queries = selectedLocations
    .valueSeq()
    .toArray()
    .map((item) => {
      return {
        queryKey: [item.value],
        queryFn: () => getData(item.value + ".json"),
      }
    })
  const datas: any = useQueries(queries)

  const data = useMemo(
    () => combineDatas(datas),
    [datas.map((res) => res.status)]
  )

  const { denom, perCapitaInput } = usePerCapitaInput()
  const perCapita = denom === "per_capita"

  const { preferHcdData, preferHcdDataInput } = usePreferHcdDataInput()

  type Grouping = "five_years" | "none"

  const [grouping, setGrouping] = useState<Grouping>("five_years")

  const groupingInput = (
    <div>
      <label className="mr-3">
        <input
          type="radio"
          checked={grouping === "five_years"}
          onChange={() => setGrouping("five_years")}
        />
        <span className="ml-1">5-year averages</span>
      </label>

      <label className="mr-3">
        <input
          type="radio"
          checked={grouping === "none"}
          onChange={() => setGrouping("none")}
        />
        <span className="ml-1">No averaging</span>
      </label>
    </div>
  )

  const isMediumOrWider = useMediaQuery("only screen and (min-width: 768px)")

  return (
    <Page title="Housing Data" navIndex={0}>
      <div className="flex flex-col justify-center items-center mx-auto mb-10">
        <div className="flex m-2" />

        <div className="flex m-2">
          <MultiSelect
            options={[]}
            groupOptions={options}
            onChange={setSelectedLocations}
            itemClassFn={selectedItemClassFn}
            fuzzysortOptions={fuzzysortOptions}
          />
        </div>

        <div className="w-full flex flex-row">
          <ContainerDimensions>
            {({ width, height }) => (
              <Vega
                spec={spec(
                  width,
                  height,
                  perCapita,
                  preferHcdData,
                  grouping,
                  isMediumOrWider
                )}
                data={{ table: data }}
              />
            )}
          </ContainerDimensions>
        </div>
        {perCapitaInput}
        {groupingInput}
        {selectedLocations.some((l) => l.has_ca_hcd_data) && preferHcdDataInput}
        <DownloadData data={data} name="housing data comparisons.json" />
        {selectedLocations.some((l) => l.has_ca_hcd_data) && <HcdDataInfo />}
      </div>
    </Page>
  )
}
