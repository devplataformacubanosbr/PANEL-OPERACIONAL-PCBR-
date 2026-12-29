import React, { useState, useMemo, useEffect } from 'react';
import { supabase } from '../supabaseClient';
import { Filter, Calendar, X, ChevronDown, ChevronUp } from 'lucide-react';

import { formatDate } from '../utils/dateFormatter';
import { useOrganization } from '../context/OrganizationContext';
import { SkeletonCard } from './ui/SkeletonCard';
import { useQuery } from '@tanstack/react-query';
import { ESTADO_CIVIL_OPTIONS, SEXO_OPTIONS } from './clientView.constants';

const FETCH_PAGE_SIZE = 1000;
const PAGE_RENDER_BATCH = 150;

const CIVIL_STEMS = {
  'Solteiro(a)': ['solt'],
  'Casado(a)': ['casad'],
  'Divorciado(a)': ['divorc'],
  'Viúvo(a)': ['viud', 'viuv'],
  'União Estável': ['union', 'uniao'],
  'Separado(a) Judicialmente': ['separad'],
  Outro: ['outro', 'otro'],
};

const normalizeFilterText = (value) => String(value || '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '');

const toIsoDay = (val) => {
  if (!val) return '';
  const raw = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const slash = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (slash) return `${slash[3]}-${slash[2]}-${slash[1]}`;
  return '';
};

const hasValue = (value) => value != null && String(value).trim() !== '';

// Identificadores que SIGUEN siendo columnas reales de `clientes` — se pueden
// ordenar directo con `.order(sortField, ...)`. Cualquier otro sortField se
// asume que vive en `clientes.campos_personalizados` (JSONB, incluye los 13
// campos migratorios) y se ordena con el operador `->>` de Postgres.
const FIXED_SORT_COLUMNS = new Set([
  'nombre', 'cpf', 'telefono', 'email', 'estado_civil', 'sexo', 'nacionalidad',
  'pais', 'lugar_nacimiento', 'estado_federal', 'ciudad', 'direccion',
  'id_kommo', 'fecha_nacimiento', 'estado_cliente', 'creado_en', 'modificado_en',
]);

export default function ClientListView({ onNavigateToClient, searchQuery }) {
  const { loading: orgLoading } = useOrganization();
  const [sortField, setSortField] = useState('creado_en');
  const [sortOrder, setSortOrder] = useState('desc');

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [activeTab, setActiveTab] = useState('todos');
  const [dateFilterType, setDateFilterType] = useState('creado_en');
  const [filterNacionalidad, setFilterNacionalidad] = useState('all');
  const [filterMissingDoc, setFilterMissingDoc] = useState('all');
  const [filterDireccion, setFilterDireccion] = useState('');
  const [filterCiudadOrigen, setFilterCiudadOrigen] = useState('');
  const [filterEstadoCivil, setFilterEstadoCivil] = useState('all');
  const [filterSexo, setFilterSexo] = useState('all');
  const [visibleCount, setVisibleCount] = useState(PAGE_RENDER_BATCH);

  const {
    data: allFetchedClientes = [],
    isLoading: loading,
    isError,
    error: queryError,
    refetch,
  } = useQuery({
    queryKey: ['clientesList', sortField, sortOrder, activeTab],
    staleTime: 30_000,
    queryFn: async () => {
      const orderExpr = FIXED_SORT_COLUMNS.has(sortField) ? sortField : `campos_personalizados->>${sortField}`;

      const buildQuery = (withCount) => {
        let query = supabase
          .from('clientes')
          .select('*', withCount ? { count: 'exact' } : undefined)
          .order(orderExpr, { ascending: sortOrder === 'asc', nullsFirst: false })
          .order('id', { ascending: sortOrder === 'asc' });

        if (activeTab !== 'todos') {
          query = query.eq('estado_cliente', activeTab);
        }
        return query;
      };

      const { data: firstPage, count, error: firstError } = await buildQuery(true).range(0, FETCH_PAGE_SIZE - 1);
      if (firstError) throw firstError;

      let all = firstPage || [];

      if (all.length === FETCH_PAGE_SIZE) {
        if (typeof count === 'number') {
          const ranges = [];
          for (let from = FETCH_PAGE_SIZE; from < count; from += FETCH_PAGE_SIZE) {
            ranges.push([from, Math.min(from + FETCH_PAGE_SIZE - 1, count - 1)]);
          }
          const restPages = await Promise.all(ranges.map(([from, to]) => buildQuery(false).range(from, to)));
          for (const { data, error } of restPages) {
            if (error) throw error;
            all = all.concat(data || []);
          }
        } else {
          let from = FETCH_PAGE_SIZE;
          for (;;) {
            const { data, error } = await buildQuery(false).range(from, from + FETCH_PAGE_SIZE - 1);
            if (error) throw error;
            all = all.concat(data || []);
            if (!data || data.length < FETCH_PAGE_SIZE) break;
            from += FETCH_PAGE_SIZE;
          }
        }
      }

      // Columnas reales van DESPUÉS del spread de campos_personalizados para que
      // ninguna clave homónima del JSONB pise id, nombre, cpf, email, etc.
      // Además pre-indexamos el texto normalizado una sola vez por carga.
      return all.map(c => {
        const merged = (c.campos_personalizados && typeof c.campos_personalizados === 'object')
          ? { ...c.campos_personalizados, ...c }
          : c;

        const searchNorm = Object.values(merged)
          .filter(v => v && typeof v === 'string')
          .join(' ')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');

        return {
          ...merged,
          _searchNorm: searchNorm,
          _searchStripped: searchNorm.replace(/[.\-()\s]/g, ''),
        };
      });
    },
    enabled: !orgLoading,
  });

  const { data: distinctNationalities = [] } = useQuery({
    queryKey: ['clientesNacionalidades'],
    enabled: !orgLoading,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('clientes').select('nacionalidad').not('nacionalidad', 'is', null);
      if (error) throw error;
      const set = new Set();
      (data || []).forEach(row => {
        if (row.nacionalidad) set.add(row.nacionalidad.trim().toUpperCase());
      });
      return Array.from(set).sort();
    },
  });

  const totalCount = allFetchedClientes.length;

  const filteredClientes = useMemo(() => {
    const qRaw = searchQuery ? String(searchQuery).toLowerCase().trim() : '';
    const qNormalized = qRaw ? qRaw.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : '';
    const searchTerms = qNormalized
      ? qNormalized.split(/\s+/).map(term => ({
          term,
          stripped: term.replace(/[.\-()\s]/g, ''),
        }))
      : null;

    const dirQuery = filterDireccion.trim().toLowerCase();
    const originQuery = filterCiudadOrigen.trim().toLowerCase();

    return allFetchedClientes.filter(c => {
      if (searchTerms) {
        const allText = c._searchNorm || '';
        const allTextStripped = c._searchStripped || '';
        const matchesAll = searchTerms.every(({ term, stripped }) => (
          allText.includes(term) || (stripped.length > 0 && allTextStripped.includes(stripped))
        ));
        if (!matchesAll) return false;
      }

      if (dateFrom || dateTo) {
        const isoDay = toIsoDay(c[dateFilterType]);
        if (!isoDay) return false;
        if (dateFrom && isoDay < dateFrom) return false;
        if (dateTo && isoDay > dateTo) return false;
      }

      if (filterNacionalidad !== 'all') {
        if (normalizeFilterText(c.nacionalidad) !== normalizeFilterText(filterNacionalidad)) return false;
      }

      if (filterEstadoCivil !== 'all') {
        const stored = normalizeFilterText(c.estado_civil);
        const stems = CIVIL_STEMS[filterEstadoCivil] || [normalizeFilterText(filterEstadoCivil)];
        if (!stems.some(stem => stored.includes(stem))) return false;
      }

      if (filterSexo !== 'all') {
        const stored = normalizeFilterText(c.sexo);
        const wanted = normalizeFilterText(filterSexo);
        if (wanted.startsWith('fem')) {
          if (!stored.startsWith('fem')) return false;
        } else if (wanted.startsWith('masc')) {
          if (!stored.startsWith('masc')) return false;
        } else if (stored !== wanted) {
          return false;
        }
      }

      if (filterMissingDoc !== 'all') {
        const json = c.campos_personalizados || {};
        if (filterMissingDoc === 'no_cpf' && hasValue(c.cpf)) return false;
        if (filterMissingDoc === 'no_pasaporte' && (hasValue(c.numero_pasaporte) || hasValue(json.numero_pasaporte))) return false;
        if (filterMissingDoc === 'no_rnm' && (hasValue(c.rnm) || hasValue(json.rnm) || hasValue(c.rne) || hasValue(json.rne))) return false;
      }

      if (dirQuery !== '') {
        const addr = [c.direccion, c.direccion_estado, c.estado_federal, c.direccion_ciudad, c.ciudad, c.direccion_cep]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!addr.includes(dirQuery)) return false;
      }

      if (originQuery !== '') {
        const origin = [c.ciudad_origen, c.estado_origen, c.lugar_nacimiento, c.origen]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!origin.includes(originQuery)) return false;
      }

      return true;
    });
  }, [allFetchedClientes, searchQuery, dateFrom, dateTo, dateFilterType, filterMissingDoc, filterDireccion, filterCiudadOrigen, filterNacionalidad, filterEstadoCivil, filterSexo]);

  // Reiniciar el lote renderizado cuando cambian la búsqueda o los filtros
  useEffect(() => {
    setVisibleCount(PAGE_RENDER_BATCH);
  }, [searchQuery, activeTab, dateFrom, dateTo, dateFilterType, filterNacionalidad, filterMissingDoc, filterDireccion, filterCiudadOrigen, filterEstadoCivil, filterSexo]);

  const visibleClientes = useMemo(
    () => filteredClientes.slice(0, visibleCount),
    [filteredClientes, visibleCount]
  );

  const handleSort = (field) => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder(field.includes('fecha_vencimiento') ? 'asc' : 'desc');
    }
  };

  if (orgLoading || loading) {
    return (
      <div style={{ padding: '1.5rem 2rem' }} className="animate-fade-in">
        <div style={{ marginBottom: '2rem' }}>
          <SkeletonCard height={28} width={220} />
          <div style={{ marginTop: '0.5rem' }}>
            <SkeletonCard height={14} width={320} />
          </div>
        </div>
        <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', overflow: 'hidden' }}>
          {[1, 2, 3, 4, 5, 6].map((row) => (
            <div
              key={row}
              style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '1rem', borderBottom: row < 6 ? '1px solid var(--color-border)' : 'none' }}
            >
              <SkeletonCard height={32} width={32} radius="50%" />
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <SkeletonCard height={12} width="35%" />
                <SkeletonCard height={10} width="20%" />
              </div>
              <SkeletonCard height={12} width={90} />
              <SkeletonCard height={12} width={70} />
              <SkeletonCard height={18} width={60} radius={4} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: '2.5rem', maxWidth: '1400px', margin: '0 auto' }} className="animate-fade-in">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem' }}>
        <div>
          <h1 style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>Directorio de Clientes ({filteredClientes.length} visibles | Total: {totalCount})</h1>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem', marginTop: '0.25rem' }}>Gestiona y busca en tu base de datos de clientes.</p>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.5rem', position: 'relative' }}>
        {['todos', 'nuevo', 'verificado', 'inactivo', 'vip'].map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            style={{
              padding: '0.5rem 1rem',
              background: activeTab === tab ? 'var(--color-bg-elevated)' : 'transparent',
              border: '1px solid',
              borderColor: activeTab === tab ? 'var(--color-border)' : 'transparent',
              borderRadius: 'var(--radius-md)',
              color: activeTab === tab ? 'var(--color-text-primary)' : 'var(--color-text-secondary)',
              fontWeight: 500,
              textTransform: 'capitalize',
              cursor: 'pointer',
              transition: 'all 0.15s',
              fontSize: '0.875rem'
            }}
          >
            {tab}
          </button>
        ))}

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center' }}>
          <button
            onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
            className={`btn ${showAdvancedFilters || dateFrom || dateTo || filterNacionalidad !== 'all' || filterMissingDoc !== 'all' || filterDireccion || filterCiudadOrigen ? 'btn-primary' : 'btn-secondary'}`}
            style={{ padding: '0.5rem 1rem', display: 'flex', alignItems: 'center', gap: '0.5rem', borderRadius: 'var(--radius-md)', borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}
          >
            <Filter size={16} />
            Filtros
          </button>
        </div>

        {showAdvancedFilters && (
          <div className="animate-fade-in" style={{
            position: 'absolute',
            top: 'calc(100% + 0.5rem)',
            right: 0,
            width: '350px',
            padding: '1.5rem',
            zIndex: 50,
            background: 'var(--color-bg-elevated)',
            boxShadow: 'var(--shadow-lg)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-md)'
          }}>
            <h3 style={{ fontSize: '1rem', fontWeight: 600, marginBottom: '1rem', color: 'var(--color-text-primary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              Filtros Avanzados
              <button onClick={() => setShowAdvancedFilters(false)} className="btn btn-ghost" style={{ padding: '0.2rem' }}>
                <X size={16} />
              </button>
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

              {/* Rango de Fechas */}
              <div style={{ gridColumn: '1 / -1', background: 'var(--color-bg-primary)', padding: '1rem', borderRadius: 'var(--radius-md)' }}>
                <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-text-primary)', marginBottom: '0.75rem' }}>Filtrar por Fechas</label>
                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <div style={{ flex: '1 1 200px' }}>
                    <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Aplicar fechas a:</label>
                    <select className="form-input" value={dateFilterType} onChange={e => setDateFilterType(e.target.value)} style={{ width: '100%', fontSize: '0.875rem' }}>
                      <option value="creado_en">Fecha de Registro</option>
                      <option value="fecha_nacimiento">Fecha de Nacimiento</option>
                      <option value="fecha_vencimiento_refugio">Vencimiento de Refugio</option>
                      <option value="fecha_vencimiento_pasaporte">Vencimiento de Pasaporte</option>
                    </select>
                  </div>
                  <div style={{ flex: '1 1 120px' }}>
                    <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Desde:</label>
                    <input type="date" className="form-input" value={dateFrom} onChange={e => setDateFrom(e.target.value)} style={{ width: '100%', fontSize: '0.875rem' }} />
                  </div>
                  <div style={{ flex: '1 1 120px' }}>
                    <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Hasta:</label>
                    <input type="date" className="form-input" value={dateTo} onChange={e => setDateTo(e.target.value)} style={{ width: '100%', fontSize: '0.875rem' }} />
                  </div>
                </div>
              </div>

              {/* Nacionalidad */}
              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: 'var(--color-text-secondary)', marginBottom: '0.5rem' }}>Nacionalidad</label>
                <select className="form-input" value={filterNacionalidad} onChange={e => setFilterNacionalidad(e.target.value)} style={{ width: '100%', fontSize: '0.875rem' }}>
                  <option value="all">Cualquier Nacionalidad</option>
                  {distinctNationalities.map(nac => (
                    <option key={nac} value={nac}>{nac}</option>
                  ))}
                </select>
              </div>

              {/* Estado Civil */}
              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: 'var(--color-text-secondary)', marginBottom: '0.5rem' }}>Estado Civil</label>
                <select className="form-input" value={filterEstadoCivil} onChange={e => setFilterEstadoCivil(e.target.value)} style={{ width: '100%', fontSize: '0.875rem' }}>
                  <option value="all">Cualquier Estado Civil</option>
                  {ESTADO_CIVIL_OPTIONS.map(opt => (
                    <option key={opt} value={opt}>{opt}</option>
                  ))}
                </select>
              </div>

              {/* Sexo */}
              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: 'var(--color-text-secondary)', marginBottom: '0.5rem' }}>Sexo</label>
                <select className="form-input" value={filterSexo} onChange={e => setFilterSexo(e.target.value)} style={{ width: '100%', fontSize: '0.875rem' }}>
                  <option value="all">Ambos</option>
                  {SEXO_OPTIONS.map(opt => (
                    <option key={opt} value={opt}>{opt}</option>
                  ))}
                </select>
              </div>

              {/* Faltan Documentos */}
              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: 'var(--color-text-secondary)', marginBottom: '0.5rem' }}>Faltan Documentos</label>
                <select className="form-input" value={filterMissingDoc} onChange={e => setFilterMissingDoc(e.target.value)} style={{ width: '100%', fontSize: '0.875rem' }}>
                  <option value="all">Mostrar Todos</option>
                  <option value="no_cpf">Falta CPF</option>
                  <option value="no_pasaporte">Falta Pasaporte</option>
                  <option value="no_rnm">Falta RNM / RNE</option>
                </select>
              </div>

              {/* Dirección / Estado / Ciudad */}
              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: 'var(--color-text-secondary)', marginBottom: '0.5rem' }}>Dirección (Ciudad/Estado)</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="Ej. Santa Catarina"
                  value={filterDireccion}
                  onChange={e => setFilterDireccion(e.target.value)}
                  style={{ width: '100%', fontSize: '0.875rem' }}
                />
              </div>

              {/* Ciudad de Origen */}
              <div>
                <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: 'var(--color-text-secondary)', marginBottom: '0.5rem' }}>Ciudad de Origen</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="Ej. La Habana"
                  value={filterCiudadOrigen}
                  onChange={e => setFilterCiudadOrigen(e.target.value)}
                  style={{ width: '100%', fontSize: '0.875rem' }}
                />
              </div>

            </div>

            {(filterNacionalidad !== 'all' || filterMissingDoc !== 'all' || filterDireccion || filterCiudadOrigen || filterEstadoCivil !== 'all' || filterSexo !== 'all' || dateFrom || dateTo) && (
              <div style={{ marginTop: '1.5rem', display: 'flex', justifyContent: 'flex-end', paddingTop: '1rem', borderTop: '1px solid var(--color-border)' }}>
                <button
                  className="btn btn-ghost"
                  onClick={() => {
                    setFilterNacionalidad('all');
                    setFilterMissingDoc('all');
                    setFilterDireccion('');
                    setFilterCiudadOrigen('');
                    setFilterEstadoCivil('all');
                    setFilterSexo('all');
                    setDateFrom('');
                    setDateTo('');
                  }}
                  style={{ color: 'var(--color-danger)', fontSize: '0.875rem', padding: '0.5rem 1rem' }}
                >
                  Limpiar Filtros
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div style={{ padding: '0', background: 'var(--color-bg-base)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--color-border)', textAlign: 'left', color: 'var(--color-text-secondary)', userSelect: 'none', background: 'var(--color-bg-elevated)', textTransform: 'uppercase', fontSize: '0.75rem', letterSpacing: '0.05em' }}>
              <th onClick={() => handleSort('nombre')} style={{ padding: '1rem', fontWeight: 500, cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  Nombre {sortField === 'nombre' && (sortOrder === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
                </div>
              </th>
              <th onClick={() => handleSort('cpf')} style={{ padding: '1rem', fontWeight: 500, cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  Documento {sortField === 'cpf' && (sortOrder === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
                </div>
              </th>
              <th onClick={() => handleSort('telefono')} style={{ padding: '1rem', fontWeight: 500, cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  Teléfono {sortField === 'telefono' && (sortOrder === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
                </div>
              </th>
              <th style={{ padding: '1rem', fontWeight: 500 }}>
                Trámite
              </th>
              <th onClick={() => handleSort('fecha_vencimiento_pasaporte')} style={{ padding: '1rem', fontWeight: 500, cursor: 'pointer', color: sortField.includes('vencimiento') ? 'var(--color-primary)' : 'inherit' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  <Calendar size={14} /> Vencimiento {sortField === 'fecha_vencimiento_pasaporte' && (sortOrder === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
                </div>
              </th>
              <th onClick={() => handleSort('estado_cliente')} style={{ padding: '1rem', fontWeight: 500, cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  Estado {sortField === 'estado_cliente' && (sortOrder === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleClientes.map(cliente => (
              <tr
                key={cliente.id}
                onClick={() => onNavigateToClient(cliente.id, cliente.nombre)}
                style={{ borderBottom: '1px solid var(--color-border)', cursor: 'pointer', transition: 'background 0.15s', background: 'var(--color-bg-base)' }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--color-bg-elevated)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--color-bg-base)'; }}
              >
                <td style={{ padding: '1rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    <div style={{ width: '32px', height: '32px', borderRadius: '50%', background: 'var(--color-bg-elevated)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-secondary)', fontWeight: 600 }}>
                      {cliente.nombre ? cliente.nombre.substring(0, 2).toUpperCase() : 'CL'}
                    </div>
                    <div>
                      <div style={{ fontWeight: 500, color: 'var(--color-text-primary)' }}>{cliente.nombre || 'Sin nombre'}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{cliente.email}</div>
                    </div>
                  </div>
                </td>
                <td style={{ padding: '1rem', color: 'var(--color-text-secondary)' }}>
                  <div>{cliente.cpf || cliente.campos_personalizados?.numero_pasaporte || cliente.campos_personalizados?.rnm || '—'}</div>
                </td>
                <td style={{ padding: '1rem', color: 'var(--color-text-secondary)' }}>
                  {cliente.telefono || '—'}
                </td>
                <td style={{ padding: '1rem', color: 'var(--color-text-secondary)' }}>
                  {cliente.campos_personalizados?.tramite || cliente.tramite || '—'}
                </td>
                <td style={{ padding: '1rem', color: 'var(--color-primary)', fontWeight: 500 }}>
                  {cliente.campos_personalizados?.fecha_vencimiento_pasaporte ? formatDate(cliente.campos_personalizados.fecha_vencimiento_pasaporte) : (cliente.campos_personalizados?.fecha_vencimiento_refugio ? formatDate(cliente.campos_personalizados.fecha_vencimiento_refugio) : <span style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem', fontWeight: 400 }}>Sin fecha</span>)}
                </td>
                <td style={{ padding: '1rem' }}>
                  <span style={{
                    padding: '0.125rem 0.375rem', borderRadius: '4px', fontSize: '0.65rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', border: '1px solid transparent',
                    background: cliente.estado_cliente === 'nuevo' ? 'var(--status-procesando-bg)' : cliente.estado_cliente === 'inactivo' ? 'var(--color-bg-elevated)' : 'var(--status-completada-bg)',
                    color: cliente.estado_cliente === 'nuevo' ? 'var(--status-procesando)' : cliente.estado_cliente === 'inactivo' ? 'var(--color-text-muted)' : 'var(--status-completada)',
                    borderColor: cliente.estado_cliente === 'nuevo' ? 'var(--status-procesando-border)' : cliente.estado_cliente === 'inactivo' ? 'var(--color-border)' : 'var(--status-completada-border)'
                  }}>
                    {cliente.estado_cliente || 'nuevo'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isError ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--color-danger, #ef4444)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
            <span>Error al cargar los clientes: {queryError?.message || 'verifica tu conexión.'}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => refetch()}>
              Reintentar
            </button>
          </div>
        ) : filteredClientes.length === 0 ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>
            No se encontraron clientes.
          </div>
        ) : filteredClientes.length > visibleCount ? (
          <div style={{ padding: '1rem', textAlign: 'center', borderTop: '1px solid var(--color-border)', background: 'var(--color-bg-elevated)' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setVisibleCount(prev => prev + PAGE_RENDER_BATCH)}
            >
              Mostrar más clientes ({visibleCount} de {filteredClientes.length})
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
