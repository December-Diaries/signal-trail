function valueOrNull(value) {
  return value === undefined || value === "" ? null : value;
}

export function publicNeuron(row) {
  return {
    id: row.id,
    name: row.name,
    cellType: valueOrNull(row.cell_type),
    superclass: valueOrNull(row.superclass),
    cellClass: valueOrNull(row.cell_class),
    cellSubclass: valueOrNull(row.cell_subclass),
    neurotransmitter: valueOrNull(row.neurotransmitter),
    side: valueOrNull(row.side),
    role: row.role,
    x: row.x,
    y: row.y,
    inDegree: row.in_degree,
    outDegree: row.out_degree,
    inSynapses: row.in_synapses,
    outSynapses: row.out_synapses,
  };
}

export function publicNeuronSummary(row) {
  return {
    id: row.id,
    name: row.name,
    cellType: valueOrNull(row.cell_type),
    superclass: valueOrNull(row.superclass),
    cellClass: valueOrNull(row.cell_class),
    side: valueOrNull(row.side),
    neurotransmitter: valueOrNull(row.neurotransmitter),
    inDegree: row.in_degree,
    outDegree: row.out_degree,
    totalSynapses: row.total_synapses ?? row.in_synapses + row.out_synapses,
  };
}
